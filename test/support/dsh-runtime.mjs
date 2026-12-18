/**
 * Test-only helper that resolves DSH's supplied peer packages from the same
 * installation that runs the tests, mirroring what the DSH host does for an
 * installed bundle. No workspace dependencies are required.
 */
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

/**
 * Read and verify the DSH CLI manifest at a candidate install root.
 * @param {string} dir - candidate `@deepseek-ai/dsh` package directory.
 * @returns {Record<string, unknown> | undefined} the manifest when it is the CLI package.
 */
function readDshManifest(dir) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return manifest.name === '@deepseek-ai/dsh' ? manifest : undefined
  } catch {
    return undefined
  }
}

/**
 * Locate the installed DSH CLI used to supply peer packages.
 * @returns {string | undefined} absolute package directory, or undefined when unavailable.
 */
export function findDshInstall() {
  const configured = process.env.DSH_INSTALL_DIR
  if (configured !== undefined) {
    const dir = resolve(configured)
    if (readDshManifest(dir) !== undefined) return dir
  }
  try {
    const require = createRequire(import.meta.url)
    const packagePath = require.resolve('@deepseek-ai/dsh/package.json')
    return readDshManifest(dirname(packagePath)) === undefined ? undefined : dirname(packagePath)
  } catch {
    return undefined
  }
}

/**
 * Locate a tree from which the DSH peer packages can be resolved.
 *
 * Prefer the installed DSH CLI (`DSH_INSTALL_DIR` or a resolvable
 * `@deepseek-ai/dsh` package) to mirror the host, but fall back to this
 * repository's declared devDependencies when no CLI install is configured.
 * This keeps provider/policy tests from silently skipping on a normal checkout.
 *
 * @returns {string | undefined} a directory whose Node resolution exposes both
 *   `@deepseek-ai/dsh-sandbox` and `@deepseek-ai/cordis`.
 */
export function findDshRuntimeRoot() {
  const install = findDshInstall()
  if (install !== undefined) return install
  try {
    const require = createRequire(join(repoRoot, 'package.json'))
    require.resolve('@deepseek-ai/dsh-sandbox/package.json')
    require.resolve('@deepseek-ai/cordis/package.json')
    return repoRoot
  } catch {
    return undefined
  }
}

/**
 * Resolve the host-supplied packages used by the provider and its tests from an
 * installed DSH tree or repository peer installation, then register an ESM
 * resolve hook for them.
 * @param {string} runtimeRoot - directory accepted by {@link findDshRuntimeRoot}.
 */
export function registerDshPeers(runtimeRoot) {
  const require = createRequire(join(runtimeRoot, 'package.json'))
  const urls = new Map()
  for (const name of ['@deepseek-ai/dsh-sandbox', '@deepseek-ai/cordis']) {
    const packagePath = require.resolve(`${name}/package.json`)
    const manifest = JSON.parse(readFileSync(packagePath, 'utf8'))
    if (typeof manifest.main !== 'string') throw new Error(`${name} has no main entry`)
    urls.set(name, pathToFileURL(join(dirname(packagePath), manifest.main)).href)
  }
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const url = urls.get(specifier)
      return url === undefined ? nextResolve(specifier, context) : { url, shortCircuit: true }
    },
  })
}
