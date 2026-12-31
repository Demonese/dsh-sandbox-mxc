import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { EXEC_BRIDGE_PATH } from '../src/exec-launcher.js'
import { POLICY_VERSION } from '../src/runner-policy.js'
import {
  FIXED_NETWORK_POLICY,
  FIXED_UI_POLICY,
  buildWorkloadRequest,
} from '../src/runner-request.js'
import { SUBPROCESS_CONTROL_BRIDGE_PATH } from '../src/subprocess-control.js'
import { SESSION_TEMP_ENV } from '../src/session-temp.js'
import { toWindowsCommandLine } from '../src/win32-command.js'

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

/** Run with os.homedir() pointing at a chosen directory. */
function withHome(directory, run) {
  const names = ['USERPROFILE', 'HOMEDRIVE', 'HOMEPATH']
  const previous = {}
  for (const name of names) {
    previous[name] = process.env[name]
    delete process.env[name]
  }
  if (directory !== undefined) process.env.USERPROFILE = directory
  try {
    return run()
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
}

/** Run with os.homedir() pointing at a nonexistent directory. */
function withMissingHome(run) {
  return withHome(join(tmpdir(), `dsh-mxc-missing-home-${randomUUID()}`), run)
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

test('wraps the caller in the control bridge when DSH requests a subprocess control channel', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-control-')
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const argv = [
    'C:\\Program Files\\nodejs\\node.exe',
    '--max-old-space-size=256',
    join(workspace, 'worker.js'),
    'arg with spaces',
    'say "hello"',
  ]
  const environment = {
    ...env(),
    DSH_SUBPROCESS_CONTROL: 'pipe',
  }
  const request = buildWorkloadRequest({
    policy: readOnlyPolicy(workspace, [workspace]),
    argv,
    cwd: workspace,
    environment,
    controlBridge: true,
  })

  assert.equal(
    request.command,
    toWindowsCommandLine([process.execPath, SUBPROCESS_CONTROL_BRIDGE_PATH, '--', ...argv]),
  )
  assert.equal(request.environment.DSH_SUBPROCESS_CONTROL, 'pipe')
  assert.equal(request.environment.SystemRoot, 'C:\\Windows')
  assert.equal(request.environment.LOCALAPPDATA, 'C:\\Users\\tester\\AppData\\Local')
  assert.equal(request.workingDirectory, workspace)
  assert.deepEqual(request.filesystem, {
    readwritePaths: [],
    readonlyPaths: [workspace],
  })

  assert.throws(() => buildWorkloadRequest({
    policy: readOnlyPolicy(workspace, [workspace]),
    argv: [],
    cwd: workspace,
    environment,
    controlBridge: true,
  }), /argv/u)
})

test('grants a configured session temp directory and wraps normal-mode workloads', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-session-temp-')
  const workspace = join(root, 'workspace')
  const sessionTemp = join(root, 'session-temp')
  mkdirSync(workspace)
  mkdirSync(sessionTemp)
  const argv = [process.execPath, '-e', 'process.exit(0)', 'arg with spaces']

  const readOnlyRequest = buildWorkloadRequest({
    policy: {
      ...readOnlyPolicy(workspace, [workspace]),
      sessionTempDir: sessionTemp,
    },
    argv,
    cwd: workspace,
    environment: env(),
  })
  assert.equal(
    readOnlyRequest.command,
    toWindowsCommandLine([process.execPath, EXEC_BRIDGE_PATH, '--', ...argv]),
  )
  assert.equal(readOnlyRequest.environment[SESSION_TEMP_ENV], sessionTemp)
  assert.deepEqual(readOnlyRequest.filesystem, {
    readwritePaths: [sessionTemp],
    readonlyPaths: [workspace],
  })

  const workspaceRequest = buildWorkloadRequest({
    policy: {
      ...workspaceWritePolicy(workspace, [workspace], ['C:\\', 'D:\\']),
      sessionTempDir: sessionTemp,
    },
    argv,
    cwd: workspace,
    environment: env(),
  })
  assert.equal(
    workspaceRequest.command,
    toWindowsCommandLine([process.execPath, EXEC_BRIDGE_PATH, '--', ...argv]),
  )
  assert.deepEqual(workspaceRequest.filesystem, {
    readwritePaths: [workspace, sessionTemp],
    readonlyPaths: ['C:\\', 'D:\\'],
  })

  const controlRequest = buildWorkloadRequest({
    policy: {
      ...readOnlyPolicy(workspace, [workspace]),
      sessionTempDir: sessionTemp,
    },
    argv,
    cwd: workspace,
    environment: { ...env(), DSH_SUBPROCESS_CONTROL: 'pipe' },
    controlBridge: true,
  })
  assert.equal(
    controlRequest.command,
    toWindowsCommandLine([process.execPath, SUBPROCESS_CONTROL_BRIDGE_PATH, '--', ...argv]),
  )
  assert.equal(controlRequest.environment[SESSION_TEMP_ENV], sessionTemp)
})

test('rejects session temp directories that are redirected, missing, or overlap the workspace', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-session-temp-invalid-')
  const workspace = join(root, 'workspace')
  const inside = join(workspace, 'inside')
  mkdirSync(workspace)
  mkdirSync(inside)

  const requestWithTemp = (temp, workspaceRoot = workspace) => buildWorkloadRequest({
    policy: {
      ...workspaceWritePolicy(workspaceRoot, [workspaceRoot]),
      sessionTempDir: temp,
    },
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: workspaceRoot,
    environment: env(),
  })

  assert.throws(() => requestWithTemp(join(root, 'missing-temp')), /cannot resolve directory/u)
  assert.throws(() => requestWithTemp(inside), /must not overlap/u)

  const parentTemp = join(root, 'parent-temp')
  const childWorkspace = join(parentTemp, 'workspace')
  mkdirSync(childWorkspace, { recursive: true })
  assert.throws(() => requestWithTemp(parentTemp, childWorkspace), /must not overlap/u)

  const decoy = join(root, 'junction-target')
  const linkedTemp = join(root, 'linked-temp')
  mkdirSync(decoy)
  try {
    symlinkSync(decoy, linkedTemp, 'junction')
  } catch {
    // Junctions can be unavailable in restricted environments; the other
    // revalidation cases above still cover this function's fail-closed path.
  }
  if (existsSync(linkedTemp)) {
    assert.throws(() => requestWithTemp(linkedTemp), /physical directory/u)
  }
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

  assert.throws(() => withMissingHome(() => buildWorkloadRequest({
    policy: readOnlyPolicy('C:\\work', ['C:\\']),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: 'C:\\',
    environment: { SystemRoot: 'C:\\Windows' },
  })), /LOCALAPPDATA/u)

  assert.throws(() => buildWorkloadRequest({
    policy: readOnlyPolicy('C:\\work', ['C:\\']),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: 'C:\\',
    environment: { LOCALAPPDATA: 'C:\\Users\\tester' },
  }), /SYSTEMROOT/u)

  for (const emptyEnvironment of [
    { SystemRoot: '', LOCALAPPDATA: 'C:\\x' },
    { SystemRoot: 'C:\\Windows', LOCALAPPDATA: '' },
    { SystemRoot: ' \t ', LOCALAPPDATA: 'C:\\x' },
    { SystemRoot: 'C:\\Windows', LOCALAPPDATA: '   ' },
  ]) {
    assert.throws(() => buildWorkloadRequest({
      policy: readOnlyPolicy('C:\\work', ['C:\\']),
      argv: ['cmd.exe', '/c', 'exit', '0'],
      cwd: 'C:\\',
      environment: emptyEnvironment,
    }), /must not be empty/u)
  }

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

test('fills a scrubbed LOCALAPPDATA from the provider Host hint or known profile directory', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-localappdata-')
  const workspace = join(root, 'workspace')
  const hostLocal = join(root, 'host-local')
  const knownHome = join(root, 'known-home')
  const knownLocal = join(knownHome, 'AppData', 'Local')
  const decoyTemp = join(root, 'AppData', 'Local', 'Temp')
  mkdirSync(workspace)
  mkdirSync(hostLocal)
  mkdirSync(knownLocal, { recursive: true })
  mkdirSync(decoyTemp, { recursive: true })

  const argv = ['cmd.exe', '/c', 'exit', '0']
  const basePolicy = readOnlyPolicy(workspace, [workspace])
  const policyWithHost = { ...basePolicy, hostLocalAppData: hostLocal }

  const fromHost = buildWorkloadRequest({
    policy: policyWithHost,
    argv,
    cwd: workspace,
    environment: { SystemRoot: 'C:\\Windows', TEMP: decoyTemp },
  })
  assert.equal(fromHost.environment.LOCALAPPDATA, hostLocal)

  const fromKnownProfile = withHome(knownHome, () => buildWorkloadRequest({
    policy: basePolicy,
    argv,
    cwd: workspace,
    environment: { SystemRoot: 'C:\\Windows', TEMP: decoyTemp },
  }))
  assert.equal(fromKnownProfile.environment.LOCALAPPDATA, knownLocal)

  assert.throws(() => withMissingHome(() => buildWorkloadRequest({
    policy: basePolicy,
    argv,
    cwd: workspace,
    environment: { SystemRoot: 'C:\\Windows', TEMP: decoyTemp },
  })), /LOCALAPPDATA/u)

  const callerLocal = join(root, 'caller-local')
  const callerProvided = buildWorkloadRequest({
    policy: policyWithHost,
    argv,
    cwd: workspace,
    environment: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: callerLocal },
  })
  assert.equal(callerProvided.environment.LOCALAPPDATA, callerLocal)

  assert.throws(() => buildWorkloadRequest({
    policy: policyWithHost,
    argv,
    cwd: workspace,
    environment: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: '' },
  }), /must not be empty/u)
})

test('canonicalizes an outside or junction cwd into a read grant and preserves environment strings', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-cwd-')
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside space & 测试')
  const junction = join(root, 'cwd-link')
  mkdirSync(workspace)
  mkdirSync(outside)
  try {
    symlinkSync(outside, junction, 'junction')
  } catch {
    t.skip('junction creation is not available in this environment')
    return
  }

  const trickyEnvironment = {
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Users\\测试\\AppData\\Local',
    EMPTY: '',
    EQUALS: 'a=b=c',
    QUOTES: '"quoted"',
    NEWLINE: 'line1\nline2',
    UNICODE: '测试 😀',
  }
  const viaOutside = buildWorkloadRequest({
    policy: readOnlyPolicy(workspace, [workspace]),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: outside,
    environment: trickyEnvironment,
  })
  assert.equal(viaOutside.workingDirectory, outside)
  assert.deepEqual(viaOutside.filesystem, {
    readwritePaths: [],
    readonlyPaths: [workspace, outside],
  })
  assert.deepEqual(viaOutside.environment, trickyEnvironment)

  const viaJunction = buildWorkloadRequest({
    policy: readOnlyPolicy(workspace, [workspace]),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: junction,
    environment: env(),
  })
  assert.equal(viaJunction.workingDirectory, outside)
  assert.deepEqual(viaJunction.filesystem, {
    readwritePaths: [],
    readonlyPaths: [workspace, outside],
  })
})

test('rejects a cwd symlink that resolves to a UNC path', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-unc-')
  const workspace = join(root, 'workspace')
  const cwdLink = join(root, 'cwd-unc-link')
  mkdirSync(workspace)
  try {
    symlinkSync('\\\\localhost\\C$\\Windows', cwdLink, 'dir')
  } catch (error) {
    t.skip(`UNC symlink creation is not available: ${error.code ?? error.message}`)
    return
  }
  let resolved
  try {
    resolved = realpathSync.native(cwdLink)
  } catch (error) {
    t.skip(`UNC symlink target is not reachable: ${error.code ?? error.message}`)
    return
  }
  if (!resolved.startsWith('\\\\')) {
    t.skip(`UNC symlink did not resolve to a UNC path: ${resolved}`)
    return
  }
  assert.throws(
    () => buildWorkloadRequest({
      policy: readOnlyPolicy(workspace, [workspace]),
      argv: ['cmd.exe', '/c', 'exit', '0'],
      cwd: cwdLink,
      environment: env(),
    }),
    /working directory resolves to a UNC or network path/u,
  )
})

test('rejects readwrite paths whose physical directory differs from the granted spelling', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = tempTree(t, 'dsh-mxc-request-link-')
  const workspace = join(root, 'workspace')
  const junction = join(root, 'workspace-link')
  mkdirSync(workspace)
  try {
    symlinkSync(workspace, junction, 'junction')
  } catch {
    t.skip('junction creation is not available in this environment')
    return
  }

  assert.throws(() => buildWorkloadRequest({
    policy: workspaceWritePolicy(workspace, [workspace, junction], ['C:\\']),
    argv: ['cmd.exe', '/c', 'exit', '0'],
    cwd: workspace,
    environment: env(),
  }), /must be the physical directory path/u)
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
    cwd: '\\\\.\\pipe\\mxc-test',
  }), /absolute Windows directory.*device namespaces/u)
  assert.throws(() => buildWorkloadRequest({
    ...common,
    policy: readOnlyPolicy(workspace, [workspace]),
    cwd: '\\\\server\\share\\dir',
  }), /UNC and network working directories/u)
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
