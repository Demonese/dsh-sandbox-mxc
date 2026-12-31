import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = fileURLToPath(new URL('..', import.meta.url))
const readJson = path => JSON.parse(readFileSync(join(root, path), 'utf8'))
const sha256 = path => createHash('sha256').update(readFileSync(join(root, path))).digest('hex')
const pkg = readJson('package.json')
const lock = readJson('package-lock.json')

/** Directories ignored by the repository (see `.gitignore`) and never repository text. */
const ignoredDirectories = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.cache',
  '.npm-cache',
  '.idea',
  '.vscode',
])

/** List repository files without descending into ignored directories. */
function listFiles(dir, files = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (ignoredDirectories.has(entry.name)) continue
      listFiles(join(dir, entry.name), files)
    } else if (entry.isFile()) {
      files.push(join(dir, entry.name))
    }
  }
  return files
}

const files = listFiles(root)
const textExtensions = new Set(['.editorconfig', '.gitattributes', '.gitignore', '.js', '.json', '.md', '.mjs', '.svg', '.yaml', '.yml'])
const textFiles = files.filter(file => textExtensions.has(extname(file)) || ['.gitattributes', '.gitignore', '.editorconfig', 'LICENSE'].includes(basename(file)))

test('manifest declares the expected DSH bundle, platform, and engine requirements', () => {
  assert.equal(pkg.name, '@chuikingshek/dsh-sandbox-mxc')
  assert.equal(lock.name, pkg.name)
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].name, pkg.name)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.equal(pkg.license, 'MIT')
  assert.equal(lock.packages[''].license, pkg.license)
  assert.equal(pkg.private, undefined, 'the package must remain publishable')
  assert.deepEqual(pkg.publishConfig, { access: 'public' })
  assert.deepEqual(pkg.repository, {
    type: 'git',
    url: 'git+https://github.com/Demonese/dsh-sandbox-mxc.git',
  })
  assert.equal(pkg.homepage, 'https://github.com/Demonese/dsh-sandbox-mxc#readme')
  assert.deepEqual(pkg.bugs, { url: 'https://github.com/Demonese/dsh-sandbox-mxc/issues' })
  assert.equal(pkg.type, 'module')
  assert.deepEqual(pkg.engines, {
    node: '^24.22.3 || >=26.13.1',
    dsh: '>=0.3.0-rc.1',
  })
  assert.deepEqual(pkg.dsh.bundle, {
    platforms: ['win32'],
    patch: './cordis.patch.yml',
  })
  assert.deepEqual(pkg.dsh.client, { platform: 'web' })
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-sandbox'], '>=0.3.0-rc.1')
  assert.equal(pkg.devDependencies['@deepseek-ai/dsh-sandbox'], '>=0.3.0-rc.1')
  assert.deepEqual(pkg.exports, {
    '.': './index.js',
    './client': './client.js',
    './runner': './runner.js',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
    './package.json': './package.json',
  })
})

test('keeps the MXC SDK as a development dependency only', () => {
  assert.equal(pkg.dependencies?.['@microsoft/mxc-sdk'], undefined)
  assert.equal(pkg.devDependencies?.['@microsoft/mxc-sdk'], '1.3.0')
  assert.equal(lock.lockfileVersion, 3)
  assert.equal(lock.packages[''].dependencies?.['@microsoft/mxc-sdk'], undefined)
  assert.equal(lock.packages[''].devDependencies?.['@microsoft/mxc-sdk'], '1.3.0')
  assert.equal(lock.packages['node_modules/@microsoft/mxc-sdk']?.version, '1.3.0')
  assert.equal(lock.packages['node_modules/@microsoft/mxc-sdk']?.dev, true)
})

test('declares only the DSH schema utility as a runtime dependency', () => {
  assert.deepEqual(pkg.dependencies, {
    '@deepseek-ai/schemastery': '~3.20.1',
  })
  assert.deepEqual(lock.packages[''].dependencies, {
    '@deepseek-ai/schemastery': '~3.20.1',
  })
  assert.equal(lock.packages['node_modules/@deepseek-ai/schemastery']?.version, '3.20.1')
  assert.notEqual(lock.packages['node_modules/@deepseek-ai/schemastery']?.dev, true)
})

test('the bundle patch disables the stock sandbox row and inserts the MXC provider', () => {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- id: sandbox\n\s+disabled: true/)
  assert.match(patch, /- id: sandbox-mxc\n\s+name: '@chuikingshek\/dsh-sandbox-mxc'/)
  assert.equal(patch.includes('@deepseek-ai/dsh-sandbox-local'), false, 'the patch must not re-declare the stock provider row')
})

test('runtime, metadata, and documentation files are present and listed for packaging', () => {
  for (const path of [
    'index.js',
    'client.js',
    'runner.js',
    'src/provider.js',
    'src/policy.js',
    'src/runner-policy.js',
    'src/runner-cli.js',
    'src/runner-request.js',
    'src/subprocess-control.js',
    'src/control-frames.js',
    'src/control-proxy.js',
    'src/control-bridge.js',
    'src/exec-launcher.js',
    'src/exec-bridge.js',
    'src/session-temp.js',
    'src/local-app-data.js',
    'src/base-container.js',
    'src/wxc-config.js',
    'src/wxc-exec.js',
    'src/wxc-failure.js',
    'src/paths.js',
    'src/win32-command.js',
    'src/errors.js',
    'src/contract.js',
    'src/prompt.js',
    'src/support-status.js',
    'src/settings-route.js',
    'cordis.patch.yml',
    'locale/en.json',
    'locale/zh.json',
    'icon.svg',
    'bin/wxc-exec.exe',
    'bin/arm64/wxc-exec.exe',
    'bin/wxc-exec.LICENSE.md',
    'README.md',
    'LICENSE',
    'docs/INSTALLATION.md',
    'docs/ARCHITECTURE.md',
    'docs/MXC-INTEGRATION.md',
    'docs/DECISIONS.md',
    'docs/LIMITATIONS.md',
    'docs/TESTING.md',
    'docs/DEVELOPMENT.md',
  ]) {
    assert.equal(existsSync(join(root, path)), true, `${path} must exist`)
  }
  for (const entry of ['index.js', 'client.js', 'runner.js', 'src', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'docs', 'bin', 'README.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(entry), `package.json files must include ${entry}`)
  }
  const icon = statSync(join(root, 'icon.svg'))
  assert.ok(icon.size > 0 && icon.size < 256 * 1024, 'icon must be a nonempty image under 256 KiB')
  const svg = readFileSync(join(root, 'icon.svg'), 'utf8')
  assert.match(svg, /^<svg\b/)
  assert.match(svg, /viewBox="0 0 36 36"/)
  assert.equal(/<script\b|<text\b|foreignObject/i.test(svg), false, 'icon must be self-contained geometry')

  const license = readFileSync(join(root, 'LICENSE'), 'utf8')
  assert.match(license, /^Copyright \d{4} /)
  assert.match(license, /Permission is hereby granted, free of charge/)
  assert.match(license, /THE SOFTWARE IS PROVIDED/)

  // Each vendored executor must stay the exact binary from the pinned MXC SDK
  // release; the upstream MIT notice ships beside them.
  for (const { architecture, packaged, sdk, sha256: expectedSha256 } of [
    {
      architecture: 'x64',
      packaged: 'bin/wxc-exec.exe',
      sdk: 'node_modules/@microsoft/mxc-sdk/bin/x64/wxc-exec.exe',
      sha256: '99d697f3a29b16432ed6e53b339302acb554cf7750526a9815416e4311bc1bb5',
    },
    {
      architecture: 'arm64',
      packaged: 'bin/arm64/wxc-exec.exe',
      sdk: 'node_modules/@microsoft/mxc-sdk/bin/arm64/wxc-exec.exe',
      sha256: '328cc9bc9513a4091b0c35c630f698dd021804693589179646d6fe8d5730c912',
    },
  ]) {
    assert.equal(
      sha256(packaged),
      expectedSha256,
      `${packaged} must match the reviewed @microsoft/mxc-sdk@1.3.0 ${architecture} binary`,
    )
    const devWxc = join(root, sdk)
    if (existsSync(devWxc)) {
      assert.equal(
        sha256(packaged),
        sha256(sdk),
        `refresh ${packaged} from the pinned devDependency after an SDK upgrade`,
      )
    }
  }
  const wxcLicense = readFileSync(join(root, 'bin/wxc-exec.LICENSE.md'), 'utf8')
  assert.match(wxcLicense, /Copyright \(c\) Microsoft Corporation/)
  assert.match(wxcLicense, /Permission is hereby granted, free of charge/)
  assert.match(wxcLicense, /THE SOFTWARE IS PROVIDED/)

  const markdown = [
    'README.md',
    ...readdirSync(join(root, 'docs')).filter(name => name.endsWith('.md')).map(name => `docs/${name}`),
  ]
  for (const file of markdown) {
    const content = readFileSync(join(root, file), 'utf8')
    for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].trim()
      if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target)) continue
      const path = target.split('#')[0]
      if (path === '') continue
      assert.equal(
        existsSync(join(dirname(join(root, file)), path)),
        true,
        `${file}: relative link target ${target} does not exist`,
      )
    }
  }
})

test('npm package allowlist excludes repository-only scripts and workflows', () => {
  assert.deepEqual(pkg.files, [
    'index.js',
    'client.js',
    'runner.js',
    'src',
    'cordis.patch.yml',
    'locale/*.json',
    'icon.svg',
    'docs',
    'bin',
    'README.md',
    'LICENSE',
  ], 'package.json files must stay the exact publish allowlist; scripts/ and .github/ are repository-only')
})

test('locale metadata is complete for both shipped languages', () => {
  for (const locale of ['en', 'zh']) {
    const { meta } = readJson(`locale/${locale}.json`)
    assert.equal(typeof meta.title, 'string')
    assert.ok(meta.title.length > 0)
    assert.equal(typeof meta.description, 'string')
    assert.match(meta.description, /BaseContainer/)
    assert.equal(meta.detail, undefined, 'the plugin uses the README fallback, not a feature-image detail document')
  }
})

test('.gitattributes enforces LF for text files and keeps the executor binary', () => {
  const attributes = readFileSync(join(root, '.gitattributes'), 'utf8')
  assert.match(attributes, /^\* text=auto eol=lf$/m)
  assert.match(attributes, /^\*\.exe binary$/m)
})

test('all repository text files use LF and all JavaScript files parse', () => {
  for (const file of textFiles) {
    const content = readFileSync(file, 'utf8')
    assert.equal(content.includes('\r'), false, `${relative(root, file)} must use LF line endings`)
  }
  for (const file of files.filter(path => /\.m?js$/.test(path))) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    assert.equal(result.status, 0, `${relative(root, file)} failed syntax check:\n${result.stderr}`)
  }
})
