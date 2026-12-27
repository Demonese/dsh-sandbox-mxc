/**
 * Middle-tier PTC coverage with the real DSH PTC Node worker.
 *
 * The worker from the installed DSH (`@deepseek-ai/dsh-ptc-runtime-node/process`) is
 * the control-mode target, and the test process implements the host side of
 * its control protocol (`test/support/ptc-worker-host.mjs`). Both tests run
 * the same programs under the environment DSH's PTC host leaves for a `code
 * run` worker: the first spawns the worker directly and is the baseline for
 * the harness, the second runs it inside MXC through the runner, the
 * in-container bridge, and the proxy, which is the layer this plugin owns.
 * Each program runs in its own worker process and the process is closed
 * after its run, matching the real host's temporary-process lifecycle: a
 * `code run` worker has no retained-state owner, and the host terminates
 * the worker after every run.
 * Neither test uses the DSH host process or a model key, so neither replaces
 * a real `code run` acceptance.
 *
 * The worker replaces its own `process.env` with an empty object before any
 * program runs, so container environment rewrites are not observable here;
 * the fake-target tests in `runner.test.mjs` and `runner-control.test.mjs`
 * cover those.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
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
import { dedupeWindowsPaths, enumerateExistingDriveRoots } from '../src/paths.js'
import { POLICY_VERSION, encodeRunnerPolicy } from '../src/runner-policy.js'
import { checkMxcHost } from './support/mxc-host.mjs'
import {
  PTC_DEFAULT_MAX_MESSAGE_BYTES,
  PTC_PROTOCOL_VERSION,
  PtcWorkerHost,
  buildPtcWorkerArgv,
  decodePtcWire,
  resolvePtcWorkerEntry,
} from './support/ptc-worker-host.mjs'

const runner = fileURLToPath(new URL('../runner.js', import.meta.url))
const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'
const mxc = await checkMxcHost()
const mxcSkip = mxc.available ? false : mxc.reason
const worker = resolvePtcWorkerEntry()
const workerSkip = worker.path === undefined ? worker.reason : false

/** Control message limit the DSH host gives a `node-script` worker. */
const WORKER_MAX_MESSAGE_BYTES = PTC_DEFAULT_MAX_MESSAGE_BYTES
/** Output budget for one program, sized for the large payloads below. */
const PROGRAM_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
/** Size of the large binding response and of the large completion value. */
const LARGE_PAYLOAD_BYTES = 1024 * 1024
/** File the workload program writes inside its working directory. */
const WORKLOAD_FILE = 'ptc-worker.txt'
/** File the workload program tries to write outside its working directory. */
const OUTSIDE_FILE = 'ptc-worker-outside.txt'

/** Reports which process the real worker runs as. */
const PROGRAM_IDENTITY = String.raw`
({
  sum: 1 + 1,
  cwd: process.cwd(),
  node: process.version,
})
`

/**
 * Uses program logs, Node built-ins, a host binding, and large values both
 * ways. `tools.echo` supplies the directory outside the working directory
 * that the program reads from and tries to write to.
 */
const PROGRAM_WORKLOAD = String.raw`
console.log('ptc worker log line');
const fs = await import('node:fs');
const path = await import('node:path');
const { createHash } = await import('node:crypto');
const file = path.join(process.cwd(), '${WORKLOAD_FILE}');
fs.writeFileSync(file, 'written by the real PTC worker');
const echoed = await tools.echo({ size: ${LARGE_PAYLOAD_BYTES} });
const outsideFile = path.join(echoed.outsideDir, '${OUTSIDE_FILE}');
const ambient = fs.readFileSync(path.join(echoed.outsideDir, 'ambient.txt'), 'utf8');
let outside = 'written';
try {
  fs.writeFileSync(outsideFile, 'written outside the working directory');
} catch (error) {
  outside = error.code ?? error.message;
}
const payload = 'y'.repeat(${LARGE_PAYLOAD_BYTES});
({
  written: fs.readFileSync(file, 'utf8'),
  ambient,
  outside,
  echoedLength: echoed.text.length,
  echoedDigest: createHash('sha256').update(echoed.text).digest('hex'),
  payload,
})
`

/** The environment DSH's PTC host leaves for a `code run` worker. */
function ptcMinimalEnvironment() {
  const environment = {}
  for (const [key, value] of Object.entries({
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT,
    WINDIR: process.env.windir ?? process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  })) {
    if (typeof value === 'string') environment[key] = value
  }
  return environment
}

function tempRoot(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return realpathSync.native(root)
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Spawn one process with DSH's fd 7 control-pipe arrangement and attach a host.
 *
 * @param {object} input
 * @param {string[]} input.argv - process to spawn.
 * @param {string} input.cwd - working directory.
 * @param {NodeJS.ProcessEnv} input.env - environment.
 * @param {(global: string, name: string, args: unknown) => unknown} [input.invoke] - binding implementation.
 * @param {number} [input.timeoutMs] - overall lifetime budget.
 */
function startSession({ argv, cwd, env, invoke, timeoutMs = 120000 }) {
  const child = spawn(argv[0], argv.slice(1), {
    cwd,
    env,
    windowsHide: true,
    // DSH's subprocess layer hands its target an overlapped pipe at fd 7.
    stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'overlapped'],
  })
  const control = child.stdio[7]
  const host = new PtcWorkerHost(control, { maxMessageBytes: WORKER_MAX_MESSAGE_BYTES, invoke })
  const controlErrors = []
  let controlEnded = false
  control.on('error', error => {
    controlErrors.push(error)
  })
  control.on('end', () => {
    controlEnded = true
  })
  control.on('close', () => {
    controlEnded = true
  })

  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    stdout += chunk
  })
  child.stderr.on('data', chunk => {
    stderr += chunk
  })

  const diagnostic = () => [
    '',
    `stdout:\n${stdout}`,
    `stderr:\n${stderr}`,
    `control events: ${JSON.stringify(host.events)}`,
    `control failure: ${host.failure === undefined ? 'none' : host.failure.error.stack ?? host.failure.error.message}`,
  ].join('\n')

  let exitInfo
  const exit = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Best-effort teardown; the rejection below reports the timeout.
      }
      reject(new Error(`PTC worker session timed out after ${timeoutMs}ms${diagnostic()}`))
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
  exit.catch(() => {})

  async function cleanup() {
    if (exitInfo === undefined && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill()
      } catch {
        // Already gone.
      }
      await Promise.race([exit.catch(() => undefined), delay(5000)])
    }
    try {
      control.destroy()
    } catch {
      // Already closed.
    }
  }

  return {
    host,
    exit,
    settle: () => Promise.race([exit.catch(() => undefined), delay(2000)]),
    cleanup,
    controlErrors,
    controlEnded: () => controlEnded,
    diagnostic,
    stdout: () => stdout,
    stderr: () => stderr,
  }
}

/**
 * Await one protocol step with a deadline and the session's diagnostics.
 *
 * @param {string} label - what the test is waiting for.
 * @param {Promise<unknown>} promise - protocol step.
 * @param {ReturnType<typeof startSession>} session - session that owns the step.
 * @param {number} [timeoutMs] - deadline for this step.
 * @returns {Promise<unknown>} the step's value.
 */
async function step(label, promise, session, timeoutMs = 60000) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`timed out waiting for ${label}${session.diagnostic()}`))
        }, timeoutMs)
      }),
    ])
  } catch (error) {
    // Give the spawned process time to exit so its output reaches the diagnostic.
    await session.settle()
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${label} failed: ${detail}${session.diagnostic()}`)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Evaluate one scoped-REPL program and decode its completion value.
 *
 * `scoped-repl` is the only program format DSH 0.4.0-rc.1 accepts, and
 * DSH 0.3.0-rc.5 supports it as well.
 *
 * @param {ReturnType<typeof startSession>} session - session that owns the worker.
 * @param {string} cwd - directory the worker changes into.
 * @param {string} code - scoped-REPL program; its last non-empty top-level
 *   expression statement is the completion value. Parenthesize an object
 *   literal, and end every earlier statement with a semicolon so a trailing
 *   `(...)` line cannot merge into it.
 * @param {Array<{ global: string, names: string[] }>} [namespaces] - binding namespaces.
 * @returns {Promise<any>} the decoded completion value.
 */
async function runProgram(session, cwd, code, namespaces = []) {
  const completion = await step('program completion', session.host.run(cwd, {
    code,
    programFormat: 'scoped-repl',
    retainsState: false,
    maxOutputBytes: PROGRAM_MAX_OUTPUT_BYTES,
    namespaces,
  }), session)
  assert.equal(
    completion.error,
    undefined,
    `program failed: ${JSON.stringify(completion.error)}${session.diagnostic()}`,
  )
  assert.ok(Array.isArray(completion.value), `completion has no wire value${session.diagnostic()}`)
  return decodePtcWire(completion.value)
}

/**
 * Run the two shared programs, each in its own worker process, and assert
 * what both hosts must observe.
 *
 * This mirrors the real host's temporary-process lifecycle: a `code run`
 * worker has no retained-state owner, so the host runs one program and
 * terminates the worker after it; only a retained-state owner keeps a
 * process alive across runs. Closing the session between the programs
 * gives the second program a fresh scope chain, and the per-session
 * bookkeeping (logs, binding invocations) is asserted per program.
 *
 * @param {object} spec - session arguments besides `cwd`: argv, env, invoke.
 * @param {string} cwd - working directory of each session and of each program.
 * @param {(session: ReturnType<typeof startSession>) => void} [verifySession] -
 *   checks per session after its clean exit, before cleanup.
 * @returns {Promise<any>} the workload completion value, for host-specific checks.
 */
async function runSharedProgramsPerProcess(spec, cwd, verifySession) {
  const identitySession = startSession({ ...spec, cwd })
  try {
    assert.equal(
      await step('worker readiness', identitySession.host.ready.promise, identitySession),
      PTC_PROTOCOL_VERSION,
      identitySession.diagnostic(),
    )
    const identity = await runProgram(identitySession, cwd, PROGRAM_IDENTITY)
    assert.equal(identity.sum, 2)
    assert.equal(identity.cwd, cwd)
    assert.equal(identity.node, process.version)
    // One program per process: nothing else may have run in this worker.
    assert.deepEqual(identitySession.host.logs, [], identitySession.diagnostic())
    assert.deepEqual(identitySession.host.invocations, [], identitySession.diagnostic())
    await finishSession(identitySession)
    verifySession?.(identitySession)
  } finally {
    await identitySession.cleanup()
  }

  const workloadSession = startSession({ ...spec, cwd })
  try {
    assert.equal(
      await step('worker readiness', workloadSession.host.ready.promise, workloadSession),
      PTC_PROTOCOL_VERSION,
      workloadSession.diagnostic(),
    )
    const workload = await runProgram(workloadSession, cwd, PROGRAM_WORKLOAD, [
      { global: 'tools', names: ['echo'] },
    ])
    assert.equal(workload.written, 'written by the real PTC worker')
    assert.equal(readFileSync(join(cwd, WORKLOAD_FILE), 'utf8'), 'written by the real PTC worker')
    assert.equal(workload.ambient, 'ambient content')
    assert.equal(workload.echoedLength, LARGE_PAYLOAD_BYTES)
    assert.equal(workload.echoedDigest, sha256('x'.repeat(LARGE_PAYLOAD_BYTES)))
    assert.equal(workload.payload.length, LARGE_PAYLOAD_BYTES)
    assert.equal(sha256(workload.payload), sha256('y'.repeat(LARGE_PAYLOAD_BYTES)))
    assert.deepEqual(workloadSession.host.logs, ['ptc worker log line\n'])
    assert.deepEqual(workloadSession.host.invocations, [
      { global: 'tools', name: 'echo', args: { size: LARGE_PAYLOAD_BYTES } },
    ])
    assert.equal(workloadSession.host.outputLimitCount, 0)
    assert.deepEqual(workloadSession.host.images, [])
    await finishSession(workloadSession)
    verifySession?.(workloadSession)
    return workload
  } finally {
    await workloadSession.cleanup()
  }
}

/**
 * Close the control channel and assert the worker and its host exited cleanly.
 *
 * @param {ReturnType<typeof startSession>} session - session that owns the worker.
 */
async function finishSession(session) {
  await session.host.close()
  const exit = await session.exit
  const deadline = Date.now() + 5000
  while (!session.controlEnded() && Date.now() < deadline) await delay(50)
  assert.equal(exit.code, 0, session.diagnostic())
  assert.equal(exit.signal, null)
  assert.equal(session.host.failure, undefined, session.diagnostic())
  // The worker redirects program output into log events, so nothing is raw.
  assert.equal(session.stdout(), '', session.diagnostic())
}

/**
 * Create the directory outside the working directory that the workload uses.
 *
 * @param {string} root - temporary root of the test.
 * @returns {string} the directory path.
 */
function outsideDir(root) {
  const dir = join(root, 'outside')
  mkdirSync(dir)
  writeFileSync(join(dir, 'ambient.txt'), 'ambient content')
  return dir
}

test('runs the real DSH PTC worker with the PTC startup environment outside MXC', {
  skip: windowsSkip || workerSkip,
}, async t => {
  const root = tempRoot(t, 'dsh-mxc-ptc-direct-')
  const outside = outsideDir(root)
  const workload = await runSharedProgramsPerProcess({
    argv: buildPtcWorkerArgv(worker.path, WORKER_MAX_MESSAGE_BYTES),
    env: { ...ptcMinimalEnvironment(), DSH_SUBPROCESS_CONTROL: 'pipe' },
    invoke: (global, name, args) => {
      assert.deepEqual([global, name], ['tools', 'echo'])
      return { text: 'x'.repeat(args.size), outsideDir: outside }
    },
  }, root)
  // Without a sandbox the program may write next to its working directory.
  assert.equal(workload.outside, 'written')
  assert.equal(existsSync(join(outside, OUTSIDE_FILE)), true)
})

test('runs the real DSH PTC worker inside MXC through the bridged control channel', {
  skip: windowsSkip || mxcSkip || workerSkip,
}, async t => {
  const root = tempRoot(t, 'dsh-mxc-ptc-worker-')
  const workspace = join(root, 'workspace')
  const hostLocal = join(root, 'host-local')
  mkdirSync(workspace)
  mkdirSync(hostLocal)
  const outside = outsideDir(root)
  const policy = {
    version: POLICY_VERSION,
    mode: 'workspace-write',
    workspaceRoot: workspace,
    readwritePaths: dedupeWindowsPaths([workspace]),
    readonlyPaths: dedupeWindowsPaths(enumerateExistingDriveRoots()),
    hostLocalAppData: hostLocal,
  }
  const workload = await runSharedProgramsPerProcess({
    argv: [
      process.execPath,
      runner,
      '--policy',
      encodeRunnerPolicy(policy),
      '--',
      ...buildPtcWorkerArgv(worker.path, WORKER_MAX_MESSAGE_BYTES),
    ],
    env: { ...ptcMinimalEnvironment(), DSH_SUBPROCESS_CONTROL: 'pipe' },
    invoke: (global, name, args) => {
      assert.deepEqual([global, name], ['tools', 'echo'])
      return { text: 'x'.repeat(args.size), outsideDir: outside }
    },
  }, workspace, session => {
    assert.deepEqual(session.controlErrors, [], session.diagnostic())
    assert.doesNotMatch(
      session.stderr(),
      /mxc-(?:runner|control-bridge|control-proxy): /u,
      session.diagnostic(),
    )
  })
  // The container grants the workspace only, so the outside write is denied.
  assert.notEqual(workload.outside, 'written')
  assert.equal(existsSync(join(outside, OUTSIDE_FILE)), false)
})
