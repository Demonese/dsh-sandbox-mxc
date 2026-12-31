import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  addUncoveredReadRoot,
  dedupeWindowsPaths,
  enumerateExistingDriveRoots,
} from '../src/paths.js'
import { POLICY_VERSION, encodeRunnerPolicy } from '../src/runner-policy.js'
import { checkWxcHost } from './support/wxc-host.mjs'

const runner = fileURLToPath(new URL('../runner.js', import.meta.url))
const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'
const wxc = checkWxcHost()
const wxcSkip = wxc.available ? false : wxc.reason

function tempRoot(t, prefix = 'dsh-mxc-control-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return realpathSync.native(root)
}

function policyFor(mode, workspace, extras = []) {
  const ambient = enumerateExistingDriveRoots()
  if (mode === 'read-only') {
    return {
      version: POLICY_VERSION,
      mode,
      workspaceRoot: workspace,
      readwritePaths: [],
      readonlyPaths: addUncoveredReadRoot(ambient, workspace),
    }
  }
  return {
    version: POLICY_VERSION,
    mode,
    workspaceRoot: workspace,
    readwritePaths: dedupeWindowsPaths([workspace, ...extras]),
    readonlyPaths: dedupeWindowsPaths(ambient),
  }
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message)
    await delay(50)
  }
}

/**
 * Ignore the coverage-instrumentation diagnostic emitted when confined Node
 * workloads cannot write the host coverage directory.
 */
function stderrForAssertions(stderr) {
  if (process.env.NODE_V8_COVERAGE === undefined) return stderr
  return stderr.split(/\r?\n/u)
    .filter(line => !(line.startsWith('EPERM: Failed to write file ') && line.includes('node-coverage-')))
    .join('\n')
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Spawn the runner with the same fd 7 control-pipe arrangement DSH uses:
 * DSH_SUBPROCESS_CONTROL=pipe plus an overlapped inherited pipe at fd 7.
 */
function startControlSession({ policy, argv, cwd, env = process.env, timeoutMs = 30000 }) {
  const encoded = encodeRunnerPolicy(policy)
  const child = spawn(process.execPath, [runner, '--policy', encoded, '--', ...argv], {
    cwd,
    env: { ...env, DSH_SUBPROCESS_CONTROL: 'pipe' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'overlapped'],
  })
  const control = child.stdio[7]
  let stdout = ''
  let stderr = ''
  let controlText = ''
  let controlRemainder = ''
  const controlLines = []
  const controlErrors = []
  let controlEnded = false

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    stdout += chunk
  })
  child.stderr.on('data', chunk => {
    stderr += chunk
  })
  control.on('data', chunk => {
    const text = chunk.toString('utf8')
    controlText += text
    controlRemainder += text
    for (;;) {
      const newline = controlRemainder.indexOf('\n')
      if (newline === -1) break
      controlLines.push(controlRemainder.slice(0, newline))
      controlRemainder = controlRemainder.slice(newline + 1)
    }
  })
  control.on('end', () => {
    controlEnded = true
  })
  control.on('close', () => {
    controlEnded = true
  })
  control.on('error', error => {
    controlErrors.push(error)
  })

  let exitInfo
  const exitPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Best-effort teardown; the rejection below reports the timeout.
      }
      reject(new Error(`control runner timed out after ${timeoutMs}ms${diagnostic()}`))
    }, timeoutMs)
    child.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      exitInfo = { code, signal }
      resolve(exitInfo)
    })
  })
  exitPromise.catch(() => {})

  function diagnostic() {
    return `\nstdout:\n${stdout}\nstderr:\n${stderr}\ncontrol:\n${controlText}`
  }

  async function nextLine(label, waitMs = 15000) {
    const deadline = Date.now() + waitMs
    while (controlLines.length === 0) {
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for control message ${label}${diagnostic()}`)
      }
      await delay(20)
    }
    return controlLines.shift()
  }

  async function writeControl(text) {
    if (control.destroyed || !control.writable) {
      throw new Error(`control channel is not writable${diagnostic()}`)
    }
    await new Promise((resolve, reject) => {
      control.write(text, error => {
        if (error === null || error === undefined) resolve()
        else reject(error)
      })
    })
  }

  async function cleanup() {
    if (exitInfo === undefined && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill()
      } catch {
        // Already gone.
      }
      await Promise.race([exitPromise.catch(() => undefined), delay(5000)])
    }
    try {
      control.destroy()
    } catch {
      // Already closed.
    }
  }

  return {
    child,
    control,
    exit: exitPromise,
    nextLine,
    writeControl,
    cleanup,
    stdout: () => stdout,
    stderr: () => stderr,
    controlText: () => controlText,
    controlErrors,
    controlEnded: () => controlEnded,
    diagnostic,
  }
}

const TARGET_WITH_RPC = String.raw`
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';

const control = new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true });
let incoming = '';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const send = line => { control.write(line + '\n'); };

control.on('data', chunk => {
  incoming += chunk.toString('utf8');
  for (;;) {
    const newline = incoming.indexOf('\n');
    if (newline === -1) break;
    const line = incoming.slice(0, newline);
    incoming = incoming.slice(newline + 1);
    if (line === 'ping') {
      send('pong');
    } else if (line.startsWith('echo:')) {
      const payload = line.slice(5);
      send('echoed:' + sha256(payload) + ':' + payload.length);
    } else if (line === 'big') {
      const payload = 'z'.repeat(96 * 1024);
      send('big:' + payload.length + ':' + sha256(payload));
      send(payload);
    } else if (line === 'quit') {
      send('bye');
      control.end();
      setTimeout(() => process.exit(7), 200);
    }
  }
});
control.on('error', error => {
  process.stderr.write('control-error:' + error.code + '\n');
  process.exit(3);
});

process.stdout.write('stdout:start:' + process.env.DSH_SUBPROCESS_CONTROL + '\n');
process.stderr.write('stderr:start\n');
control.write('hello\n');
setTimeout(() => {
  process.stderr.write('target-timeout\n');
  process.exit(4);
}, 20000);
`

test('relays DSH control RPC through MXC and preserves stdout, stderr, and exit code', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const target = join(root, 'target.mjs')
  writeFileSync(target, TARGET_WITH_RPC)
  const session = startControlSession({
    policy: policyFor('read-only', workspace),
    argv: [process.execPath, target],
    cwd: workspace,
  })
  try {
    // The target sends a control frame before DSH sends anything. This would
    // stall on a blocking (non-overlapped) control pipe and therefore guards
    // the fd 7 pipe mode used inside MXC.
    assert.equal(await session.nextLine('target hello'), 'hello')
    await session.writeControl('ping\n')
    assert.equal(await session.nextLine('pong'), 'pong')

    const echoPayload = 'x'.repeat(96 * 1024)
    await session.writeControl(`echo:${echoPayload}\n`)
    assert.equal(
      await session.nextLine('large control echo'),
      `echoed:${sha256(echoPayload)}:${echoPayload.length}`,
    )

    await session.writeControl('big\n')
    const bigPayload = 'z'.repeat(96 * 1024)
    assert.equal(
      await session.nextLine('big control header'),
      `big:${bigPayload.length}:${sha256(bigPayload)}`,
    )
    assert.equal(await session.nextLine('big control payload'), bigPayload)

    await session.writeControl('quit\n')
    assert.equal(await session.nextLine('bye'), 'bye')
    const exit = await session.exit
    assert.equal(exit.code, 7)
    assert.equal(exit.signal, null)
    await waitFor(() => session.controlEnded(), 5000, 'parent control channel did not close')
    assert.deepEqual(session.controlErrors, [])

    assert.equal(session.stdout(), 'stdout:start:pipe\n')
    const stderr = stderrForAssertions(session.stderr())
    assert.equal(stderr, 'stderr:start\n')
    assert.doesNotMatch(stderr, /^mxc-runner: /mu)
    assert.doesNotMatch(session.stdout() + stderr, /mxc-control-bridge:/u)
  } catch (error) {
    throw new Error(`${error.message}${session.diagnostic()}`)
  } finally {
    await session.cleanup()
  }
})

test('fails closed before launch when the control marker has no inherited fd 7', {
  skip: windowsSkip,
}, t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const marker = join(workspace, 'started.txt')
  const encoded = encodeRunnerPolicy(policyFor('workspace-write', workspace))
  const result = spawnSync(process.execPath, [
    runner,
    '--policy',
    encoded,
    '--',
    process.execPath,
    '-e',
    'require("node:fs").writeFileSync(process.argv[1], "started")',
    marker,
  ], {
    cwd: workspace,
    env: { ...process.env, DSH_SUBPROCESS_CONTROL: 'pipe' },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore'],
  })
  assert.equal(result.status, 127, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /^mxc-runner: /mu)
  assert.equal(existsSync(marker), false, 'no workload may start without the inherited control pipe')
})

const TARGET_PTC_MINIMAL = String.raw`
import { Socket } from 'node:net';

const control = new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true });
control.on('data', chunk => {
  if (chunk.toString('utf8').includes('quit')) {
    control.end();
    setTimeout(() => process.exit(0), 100);
  }
});
control.on('error', () => process.exit(2));
control.write('env:' + JSON.stringify({
  marker: process.env.DSH_SUBPROCESS_CONTROL,
  localAppData: process.env.LOCALAPPDATA,
  temp: process.env.TEMP,
  tmp: process.env.TMP,
  hostMarker: process.env.DSH_MXC_PTC_MARKER,
}) + '\n');
setTimeout(() => process.exit(4), 15000);
`

test('runs a control-mode PTC-minimal environment using the provider Host LOCALAPPDATA hint', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const hostLocal = join(root, 'host-local')
  mkdirSync(workspace)
  mkdirSync(hostLocal)
  const minimalEnvironment = {}
  for (const [key, value] of Object.entries({
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT,
    WINDIR: process.env.windir ?? process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  })) {
    if (typeof value === 'string') minimalEnvironment[key] = value
  }
  const target = join(root, 'target.mjs')
  writeFileSync(target, TARGET_PTC_MINIMAL)
  const session = startControlSession({
    policy: { ...policyFor('read-only', workspace), hostLocalAppData: hostLocal },
    argv: [process.execPath, target],
    cwd: workspace,
    env: minimalEnvironment,
  })
  try {
    const line = await session.nextLine('environment report')
    assert.match(line, /^env:/u)
    const out = JSON.parse(line.slice(4))
    assert.equal(out.marker, 'pipe')
    assert.match(out.localAppData, /Packages\\sandbox\./iu)
    assert.match(out.temp, /Packages\\sandbox\./iu)
    assert.match(out.tmp, /Packages\\sandbox\./iu)
    assert.equal(out.hostMarker, undefined)
    await session.writeControl('quit\n')
    const exit = await session.exit
    assert.equal(exit.code, 0)
    assert.equal(exit.signal, null)
    assert.deepEqual(session.controlErrors, [])
  } catch (error) {
    throw new Error(`${error.message}${session.diagnostic()}`)
  } finally {
    await session.cleanup()
  }
})

const TARGET_SESSION_TEMP = String.raw`
import { Socket } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const control = new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true });
control.on('data', chunk => {
  if (chunk.toString('utf8').includes('quit')) {
    control.end();
    setTimeout(() => process.exit(0), 100);
  }
});
control.on('error', () => process.exit(2));

const file = path.join(process.env.TEMP, 'control-session-temp.txt');
fs.writeFileSync(file, 'control-session-temp-data');
control.write('env:' + JSON.stringify({
  temp: process.env.TEMP,
  tmp: process.env.TMP,
  tmpdir: process.env.TMPDIR,
  localAppData: process.env.LOCALAPPDATA,
  marker: process.env.DSH_MXC_SESSION_TEMP,
  file,
}) + '\n');
setTimeout(() => process.exit(4), 15000);
`

test('uses a configured per-session temp directory for control-mode targets', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const sessionTemp = join(root, 'session-temp')
  mkdirSync(workspace)
  mkdirSync(sessionTemp)
  const target = join(root, 'target.mjs')
  writeFileSync(target, TARGET_SESSION_TEMP)
  const session = startControlSession({
    policy: { ...policyFor('read-only', workspace), sessionTempDir: sessionTemp },
    argv: [process.execPath, target],
    cwd: workspace,
  })
  try {
    const line = await session.nextLine('environment report')
    assert.match(line, /^env:/u)
    const out = JSON.parse(line.slice(4))
    assert.equal(out.temp, sessionTemp)
    assert.equal(out.tmp, sessionTemp)
    assert.equal(out.tmpdir, sessionTemp)
    assert.equal(out.marker, sessionTemp)
    assert.match(out.localAppData, /Packages\\sandbox\./iu)
    assert.equal(out.file, join(sessionTemp, 'control-session-temp.txt'))
    assert.equal(readFileSync(out.file, 'utf8'), 'control-session-temp-data')

    await session.writeControl('quit\n')
    const exit = await session.exit
    assert.equal(exit.code, 0)
    assert.equal(exit.signal, null)
    assert.deepEqual(session.controlErrors, [])
    assert.equal(existsSync(out.file), true, 'control-mode temp data must remain after exit')
    assert.equal(existsSync(sessionTemp), true)
  } catch (error) {
    throw new Error(`${error.message}${session.diagnostic()}`)
  } finally {
    await session.cleanup()
  }
})

const TARGET_WITH_LARGE_OUTPUT = String.raw`
import { Socket } from 'node:net';

const control = new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true });
control.on('data', chunk => {
  if (chunk.toString('utf8').includes('quit')) {
    control.end();
    setTimeout(() => process.exit(0), 100);
  }
});
control.on('error', () => process.exit(2));

const stdout = 'o'.repeat(128 * 1024) + '\n';
const stderr = 'e'.repeat(96 * 1024) + '\n';
process.stdout.write(stdout);
process.stderr.write(stderr);
control.write('output-written\n');
setTimeout(() => process.exit(4), 15000);
`

test('relays large workload stdout and stderr through the control bridge without loss', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const target = join(root, 'target.mjs')
  writeFileSync(target, TARGET_WITH_LARGE_OUTPUT)
  const session = startControlSession({
    policy: policyFor('read-only', workspace),
    argv: [process.execPath, target],
    cwd: workspace,
  })
  try {
    assert.equal(await session.nextLine('output-written'), 'output-written')
    await session.writeControl('quit\n')
    const exit = await session.exit
    assert.equal(exit.code, 0)
    assert.equal(exit.signal, null)
    assert.equal(session.stdout(), 'o'.repeat(128 * 1024) + '\n')
    assert.equal(
      stderrForAssertions(session.stderr()),
      'e'.repeat(96 * 1024) + '\n',
    )
    assert.deepEqual(session.controlErrors, [])
    assert.doesNotMatch(session.stderr(), /^mxc-runner: /mu)
  } catch (error) {
    throw new Error(`${error.message}${session.diagnostic()}`)
  } finally {
    await session.cleanup()
  }
})

test('reports a bridge target launch failure as a workload failure, not a runner startup failure', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const session = startControlSession({
    policy: policyFor('read-only', workspace),
    argv: [join(root, 'missing-target.exe'), 'argument'],
    cwd: workspace,
  })
  try {
    const exit = await session.exit
    assert.equal(exit.code, 1)
    assert.equal(exit.signal, null)
    assert.equal(session.stdout(), '')
    const stderr = stderrForAssertions(session.stderr())
    assert.match(stderr, /^mxc-control-bridge: target start failed: /mu)
    assert.doesNotMatch(stderr, /^mxc-runner: /mu)
  } catch (error) {
    throw new Error(`${error.message}${session.diagnostic()}`)
  } finally {
    await session.cleanup()
  }
})

const TARGET_WITH_HEARTBEAT = String.raw`
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Socket } from 'node:net';

const heartbeat = process.argv[2];
const tempFile = join(process.env.TEMP, 'mxc-control-kill-probe.txt');
writeFileSync(tempFile, 'temp-data');
const write = () => writeFileSync(heartbeat, JSON.stringify({
  at: Date.now(),
  marker: process.env.DSH_SUBPROCESS_CONTROL,
  tempDir: process.env.TEMP,
  localAppData: process.env.LOCALAPPDATA,
  tempFile,
}));
write();
setInterval(write, 100);

const control = new Socket({ fd: 7, readable: true, writable: true, allowHalfOpen: true });
control.on('data', () => {});
control.on('error', () => {});
control.write('ready\n');
setTimeout(() => process.exit(9), 30000);
`

test('kills the bridged workload and cleans its container files when the runner is terminated', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t, 'dsh-mxc-control-kill-')
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const heartbeat = join(workspace, 'heartbeat.json')
  const target = join(root, 'target.mjs')
  writeFileSync(target, TARGET_WITH_HEARTBEAT)
  const session = startControlSession({
    policy: policyFor('workspace-write', workspace),
    argv: [process.execPath, target, heartbeat],
    cwd: workspace,
  })
  const readHeartbeat = () => {
    try {
      return JSON.parse(readFileSync(heartbeat, 'utf8'))
    } catch {
      return undefined
    }
  }
  try {
    assert.equal(await session.nextLine('target ready'), 'ready')
    await waitFor(() => readHeartbeat() !== undefined, 15000, 'workload heartbeat did not appear')
    const initial = readHeartbeat()
    assert.equal(initial.marker, 'pipe')
    await waitFor(
      () => {
        const current = readHeartbeat()
        return current !== undefined && current.at > initial.at
      },
      10000,
      'workload heartbeat did not advance',
    )
    const beforeKill = readHeartbeat()
    assert.equal(existsSync(beforeKill.tempDir), true, 'container temp should exist while the workload runs')
    assert.equal(existsSync(beforeKill.localAppData), true, 'container profile should exist while the workload runs')
    assert.equal(existsSync(beforeKill.tempFile), true, 'workload temp file should exist while it runs')

    session.child.kill()
    const exit = await session.exit
    assert.ok(
      exit.signal !== null || exit.code !== 0,
      `runner should be terminated by the kill, got code=${exit.code} signal=${exit.signal}`,
    )
    const lastHeartbeat = readHeartbeat()
    await delay(800)
    assert.equal(
      readHeartbeat()?.at,
      lastHeartbeat?.at,
      'bridged target heartbeat must stop after the runner is killed',
    )
    await waitFor(
      () => !existsSync(beforeKill.tempDir)
        && !existsSync(beforeKill.localAppData)
        && !existsSync(beforeKill.tempFile),
      5000,
      'container profile and temp files must be cleaned up after a directly killed bridged runner',
    )
  } catch (error) {
    throw new Error(`${error.message}${session.diagnostic()}`)
  } finally {
    await session.cleanup()
  }
})
