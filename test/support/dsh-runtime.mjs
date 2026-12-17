/**
 * Test-only helper that resolves DSH's supplied peer packages from the same
 * installation that runs the tests, mirroring what the DSH host does for an
 * installed bundle. No workspace dependencies are required.
 */
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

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
 * Resolve the host-supplied packages used by the provider and its tests from an
 * installed DSH tree, then register an ESM resolve hook for them.
 * @param {string} installDir - verified `@deepseek-ai/dsh` package directory.
 */
export function registerDshPeers(installDir) {
  const require = createRequire(join(installDir, 'package.json'))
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
