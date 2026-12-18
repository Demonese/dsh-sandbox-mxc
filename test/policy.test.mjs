import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  enumerateExistingDriveRoots,
  isWindowsPathCovered,
  isWindowsVolumeRoot,
  windowsPathKey,
} from '../src/paths.js'
import { findDshRuntimeRoot, registerDshPeers } from './support/dsh-runtime.mjs'

const runtimeRoot = findDshRuntimeRoot()
if (runtimeRoot !== undefined) registerDshPeers(runtimeRoot)

const dshSkip = runtimeRoot === undefined
  ? 'DSH peer packages are unavailable (set DSH_INSTALL_DIR or install devDependencies)'
  : false
const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'
const skip = dshSkip || windowsSkip

const { SandboxInvalidRootError } = runtimeRoot === undefined
  ? {}
  : await import('@deepseek-ai/dsh-sandbox')
const { buildRunnerPolicy } = runtimeRoot === undefined
  ? {}
  : await import('../src/policy.js')

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-mxc-policy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return realpathSync.native(root)
}

function expectInvalidRoot(fn, pattern) {
  assert.throws(fn, error => {
    assert.ok(error instanceof SandboxInvalidRootError, `expected SandboxInvalidRootError, got ${error?.name}: ${error?.message}`)
    assert.equal(error.code, 'SANDBOX_INVALID_ROOT')
    assert.match(error.message, pattern)
    return true
  })
}

test('rejects policy shapes outside the two confined modes', { skip }, () => {
  for (const policy of [
    null,
    undefined,
    [],
    {},
    { mode: undefined, workspaceRoot: 'C:\\work' },
    { mode: 'danger-full-access', workspaceRoot: 'C:\\work' },
    { mode: 'read-only ', workspaceRoot: 'C:\\work' },
  ]) {
    assert.throws(() => buildRunnerPolicy(policy), error => {
      assert.ok(error instanceof TypeError)
      assert.match(error.message, /only maps read-only and workspace-write/u)
      return true
    })
  }
})

test('maps read-only policies with ambient reads and ignores additional writable roots', { skip }, t => {
  const root = tempRoot(t)
  const workspace = join(root, '工作 space')
  const missing = join(root, 'missing')
  const file = join(root, 'file.txt')
  mkdirSync(workspace)
  writeFileSync(file, 'x')

  const payload = buildRunnerPolicy({
    mode: 'read-only',
    workspaceRoot: workspace,
    additionalWritableRoots: [missing, file, '\\\\server\\share\\ignored'],
  })
  assert.equal(payload.version, 1)
  assert.equal(payload.mode, 'read-only')
  assert.equal(payload.workspaceRoot, workspace)
  assert.deepEqual(payload.readwritePaths, [])
  assert.ok(payload.readonlyPaths.some(entry => isWindowsPathCovered(entry, workspace)))
  for (const entry of payload.readonlyPaths) {
    assert.equal(isWindowsVolumeRoot(entry), true, `${entry} should be an ambient volume root`)
  }
  assert.deepEqual(payload, buildRunnerPolicy({ mode: 'read-only', workspaceRoot: workspace }))

  const drives = enumerateExistingDriveRoots()
  assert.deepEqual(payload.readonlyPaths, drives)
})

test('read-only accepts a missing or volume-root workspace without granting writes', { skip }, t => {
  const root = tempRoot(t)
  const missing = join(root, 'missing-workspace')
  const missingPayload = buildRunnerPolicy({ mode: 'read-only', workspaceRoot: missing })
  assert.equal(missingPayload.mode, 'read-only')
  assert.equal(missingPayload.workspaceRoot, missing)
  assert.deepEqual(missingPayload.readwritePaths, [])

  const volumePayload = buildRunnerPolicy({ mode: 'read-only', workspaceRoot: 'C:\\' })
  assert.equal(volumePayload.workspaceRoot, 'C:\\')
  assert.deepEqual(volumePayload.readwritePaths, [])
  assert.ok(volumePayload.readonlyPaths.includes('C:\\'))
})

test('rejects non-absolute read-only workspaces', { skip }, () => {
  for (const workspaceRoot of [
    'relative',
    '\\rooted',
    'C:relative',
    undefined,
    'C:\\bad\0path',
    '\\\\.\\pipe\\mxc-test',
    '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1',
  ]) {
    expectInvalidRoot(
      () => buildRunnerPolicy({ mode: 'read-only', workspaceRoot }),
      /expected an absolute Windows directory path/u,
    )
  }
})

test('rejects UNC workspace and writable roots as unsupported network paths', { skip }, t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  for (const unc of [
    '\\\\server\\share\\dir',
    '//server/share/dir',
    '\\\\?\\UNC\\server\\share\\dir',
    '\\\\?\\unc\\server\\share\\dir',
  ]) {
    expectInvalidRoot(
      () => buildRunnerPolicy({ mode: 'read-only', workspaceRoot: unc }),
      /UNC and network paths are not supported/u,
    )
    expectInvalidRoot(
      () => buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: unc }),
      /UNC and network paths are not supported/u,
    )
    expectInvalidRoot(
      () => buildRunnerPolicy({
        mode: 'workspace-write',
        workspaceRoot: workspace,
        additionalWritableRoots: [unc],
      }),
      /UNC and network paths are not supported/u,
    )
  }
})

test('rejects workspaces whose symlink resolves to a UNC path', { skip }, t => {
  const root = tempRoot(t)
  const link = join(root, 'unc-workspace')
  try {
    symlinkSync('\\\\localhost\\C$\\Windows', link, 'dir')
  } catch (error) {
    t.skip(`UNC symlink creation is not available: ${error.code ?? error.message}`)
    return
  }
  let resolved
  try {
    resolved = realpathSync.native(link)
  } catch (error) {
    t.skip(`UNC symlink target is not reachable: ${error.code ?? error.message}`)
    return
  }
  if (!resolved.startsWith('\\\\')) {
    t.skip(`UNC symlink did not resolve to a UNC path: ${resolved}`)
    return
  }
  expectInvalidRoot(
    () => buildRunnerPolicy({ mode: 'read-only', workspaceRoot: link }),
    /resolves to a UNC or network path/u,
  )
  expectInvalidRoot(
    () => buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: link }),
    /UNC and network paths are not supported/u,
  )
})

test('maps workspace-write policies with canonical workspace and additional roots', { skip }, t => {
  const root = tempRoot(t)
  const workspace = join(root, '工作 space & (x)')
  const extra = join(root, '额外 root')
  const nested = join(workspace, 'nested')
  mkdirSync(workspace)
  mkdirSync(extra)
  mkdirSync(nested)
  writeFileSync(join(workspace, 'file.txt'), 'x')

  const payload = buildRunnerPolicy({
    mode: 'workspace-write',
    workspaceRoot: workspace,
    additionalWritableRoots: [extra, extra, nested],
  })
  assert.equal(payload.mode, 'workspace-write')
  assert.equal(payload.workspaceRoot, workspace)
  assert.deepEqual(payload.readwritePaths, [workspace, extra, nested])
  for (const entry of payload.readwritePaths) {
    assert.equal(isWindowsVolumeRoot(entry), false)
  }
  assert.deepEqual(payload.readonlyPaths, enumerateExistingDriveRoots())

  const withoutExtras = buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: workspace })
  assert.deepEqual(withoutExtras.readwritePaths, [workspace])

  const forwardSlashWorkspace = workspace.replaceAll('\\', '/')
  const normalized = buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: forwardSlashWorkspace })
  assert.equal(windowsPathKey(normalized.workspaceRoot), windowsPathKey(workspace))
  assert.deepEqual(normalized.readwritePaths.map(windowsPathKey), [windowsPathKey(workspace)])
})

test('rejects workspace-write roots that are missing, files, or relative', { skip }, t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const missing = join(root, 'missing')
  const file = join(root, 'file.txt')
  mkdirSync(workspace)
  writeFileSync(file, 'x')

  expectInvalidRoot(
    () => buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: missing }),
    /existing directory/u,
  )
  expectInvalidRoot(
    () => buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: file }),
    /existing directory/u,
  )
  expectInvalidRoot(
    () => buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: 'relative' }),
    /absolute/u,
  )
  expectInvalidRoot(
    () => buildRunnerPolicy({
      mode: 'workspace-write',
      workspaceRoot: workspace,
      additionalWritableRoots: [missing],
    }),
    /cannot read|existing directory/u,
  )
  expectInvalidRoot(
    () => buildRunnerPolicy({
      mode: 'workspace-write',
      workspaceRoot: workspace,
      additionalWritableRoots: [file],
    }),
    /existing directory/u,
  )
  expectInvalidRoot(
    () => buildRunnerPolicy({
      mode: 'workspace-write',
      workspaceRoot: workspace,
      additionalWritableRoots: ['relative'],
    }),
    /cannot read|absolute/u,
  )
})

test('rejects volume-root write grants for workspace and additional roots', { skip }, t => {
  const workspace = tempRoot(t)
  expectInvalidRoot(
    () => buildRunnerPolicy({ mode: 'workspace-write', workspaceRoot: 'C:\\' }),
    /volume root/u,
  )
  expectInvalidRoot(
    () => buildRunnerPolicy({
      mode: 'workspace-write',
      workspaceRoot: workspace,
      additionalWritableRoots: ['C:\\'],
    }),
    /volume root/u,
  )
})

test('rejects symlinked or junction additional writable roots through DSH validation', { skip }, t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const junction = join(root, 'junction-root')
  mkdirSync(workspace)
  try {
    symlinkSync(workspace, junction, 'junction')
  } catch {
    t.skip('junction creation is not available in this environment')
    return
  }
  assert.equal(existsSync(junction), true)
  expectInvalidRoot(
    () => buildRunnerPolicy({
      mode: 'workspace-write',
      workspaceRoot: workspace,
      additionalWritableRoots: [junction],
    }),
    /symlink|physical/u,
  )
})
