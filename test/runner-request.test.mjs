import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { POLICY_VERSION } from '../src/runner-policy.js'
import {
  FIXED_NETWORK_POLICY,
  FIXED_UI_POLICY,
  buildWorkloadRequest,
} from '../src/runner-request.js'

const env = () => ({
  SystemRoot: 'C:\\Windows',
  LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
  DSH_MXC_TEST: 'marker',
})

const readOnlyPolicy = (workspaceRoot, readonlyPaths) => ({
  version: POLICY_VERSION,
  mode: 'read-only',
  workspaceRoot,
  readwritePaths: [],
  readonlyPaths,
})

const workspaceWritePolicy = (workspaceRoot, readwritePaths, readonlyPaths = ['C:\\']) => ({
  version: POLICY_VERSION,
  mode: 'workspace-write',
  workspaceRoot,
  readwritePaths,
  readonlyPaths,
})

/** Create a temp root and return its physical spelling plus helper. */
function tempTree(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const physical = realpathSync.native(root)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return physical
}

test('builds a read-only request with ambient read roots, cwd read grant, and fixed network/UI', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-')
  const workspace = join(root, 'workspace')
  const cwd = join(root, 'cwd')
  mkdirSync(workspace)
  mkdirSync(cwd)
  writeFileSync(join(workspace, 'file.txt'), 'data')

  const argv = ['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', 'exit', '0']
  const request = buildWorkloadRequest({
    policy: readOnlyPolicy(workspace, [workspace]),
    argv,
    cwd,
    environment: env(),
  })

  assert.deepEqual(request.containment, { type: 'processcontainer' })
  assert.equal(request.command, 'C:\\Windows\\System32\\cmd.exe /d /s /c exit 0')
  assert.equal(request.workingDirectory, cwd)
  assert.equal(request.inheritDefaultEnvironment, false)
  assert.deepEqual(request.ui, FIXED_UI_POLICY)
  assert.deepEqual(request.network, {
    egress: FIXED_NETWORK_POLICY.egress,
    ingress: FIXED_NETWORK_POLICY.ingress,
  })
  assert.deepEqual(request.filesystem, {
    readwritePaths: [],
    readonlyPaths: [workspace, cwd],
  })
  assert.deepEqual(request.environment, env())
  assert.equal(request.timeoutMs, undefined)
  assert.equal(request.containment.config, undefined)
})

test('workspace-write honors additional roots and does not add cwd read grants under write roots', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-')
  const workspace = join(root, 'workspace')
  const extra = join(root, 'extra')
  mkdirSync(workspace)
  mkdirSync(extra)

  const request = buildWorkloadRequest({
    policy: workspaceWritePolicy(workspace, [workspace, extra], ['C:\\', 'D:\\']),
    argv: ['cmd.exe', '/c', 'echo', 'hi there'],
    cwd: workspace,
    environment: env(),
  })

  assert.equal(request.command, 'cmd.exe /c echo "hi there"')
  assert.equal(request.workingDirectory, workspace)
  assert.deepEqual(request.filesystem, {
    readwritePaths: [workspace, extra],
    readonlyPaths: ['C:\\', 'D:\\'],
  })
})

test('adds cwd as a read root only when neither read nor write roots cover it', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-')
  const workspace = join(root, 'workspace')
  const nested = join(workspace, 'nested')
  mkdirSync(nested, { recursive: true })

  const coveredByReadonly = buildWorkloadRequest({
    policy: readOnlyPolicy(workspace, [workspace]),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: nested,
    environment: env(),
  })
  assert.deepEqual(coveredByReadonly.filesystem.readonlyPaths, [workspace])

  const uncovered = buildWorkloadRequest({
    policy: readOnlyPolicy(workspace, []),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: nested,
    environment: env(),
  })
  assert.deepEqual(uncovered.filesystem.readonlyPaths, [nested])

  const coveredByWrite = buildWorkloadRequest({
    policy: workspaceWritePolicy(workspace, [workspace], ['C:\\']),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: nested,
    environment: env(),
  })
  assert.deepEqual(coveredByWrite.filesystem.readonlyPaths, ['C:\\'])
})

test('forwards the full environment and validates required names case-insensitively', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, () => {
  const request = buildWorkloadRequest({
    policy: readOnlyPolicy('C:\\work', ['C:\\']),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: 'C:\\',
    environment: {
      SystemRoot: 'C:\\Windows',
      localappdata: 'C:\\Users\\tester\\AppData\\Local',
      DSH_MXC_TEST: 'value',
      DROPPED: undefined,
    },
  })
  assert.deepEqual(request.environment, {
    SystemRoot: 'C:\\Windows',
    localappdata: 'C:\\Users\\tester\\AppData\\Local',
    DSH_MXC_TEST: 'value',
  })

  assert.throws(() => buildWorkloadRequest({
    policy: readOnlyPolicy('C:\\work', ['C:\\']),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: 'C:\\',
    environment: { SystemRoot: 'C:\\Windows' },
  }), /LOCALAPPDATA/u)

  assert.throws(() => buildWorkloadRequest({
    policy: readOnlyPolicy('C:\\work', ['C:\\']),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: 'C:\\',
    environment: { LOCALAPPDATA: 'C:\\Users\\tester' },
  }), /SYSTEMROOT/u)

  for (const invalidEnvironment of [
    undefined,
    null,
    [],
    { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\x', BAD: 7 },
    { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\x', 'BAD\0KEY': 'v' },
    { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\x', BAD: 'v\0' },
  ]) {
    assert.throws(() => buildWorkloadRequest({
      policy: readOnlyPolicy('C:\\work', ['C:\\']),
      argv: ['cmd.exe', '/c', 'exit', '0'],
      cwd: 'C:\\',
      environment: invalidEnvironment,
    }))
  }
})

test('rejects invalid mapping, argv, cwd, and write paths before launch', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-')
  const workspace = join(root, 'workspace')
  const missing = join(root, 'missing')
  mkdirSync(workspace)
  writeFileSync(join(root, 'file.txt'), 'x')

  const common = {
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: workspace,
    environment: env(),
  }

  assert.throws(() => buildWorkloadRequest({
    ...common,
    policy: readOnlyPolicy(workspace, [workspace]),
    argv: [],
  }), /argv/u)
  assert.throws(() => buildWorkloadRequest({
    ...common,
    policy: readOnlyPolicy(workspace, [workspace]),
    cwd: 'relative',
  }), /absolute Windows directory/u)
  assert.throws(() => buildWorkloadRequest({
    ...common,
    policy: readOnlyPolicy(workspace, [workspace]),
    cwd: join(root, 'file.txt'),
  }), /not a directory/u)
  assert.throws(() => buildWorkloadRequest({
    ...common,
    policy: workspaceWritePolicy(workspace, [workspace, missing]),
  }), /cannot resolve directory/u)
  assert.throws(() => buildWorkloadRequest({
    ...common,
    policy: workspaceWritePolicy(workspace, [workspace, 'C:\\']),
  }), /volume-root readwrite path/u)
  assert.throws(() => buildWorkloadRequest({
    ...common,
    policy: readOnlyPolicy(workspace, [workspace]),
    environment: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\x' },
    cwd: missing,
  }), /cannot resolve directory/u)
})
