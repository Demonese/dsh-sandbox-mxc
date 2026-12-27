import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { POLICY_VERSION, encodeRunnerPolicy } from '../src/runner-policy.js'

const skip = process.platform !== 'win32' && 'Windows filesystem semantics required'
const hookUrl = pathToFileURL(fileURLToPath(new URL('./support/fake-wxc-hook.mjs', import.meta.url))).href
const runnerPath = fileURLToPath(new URL('../runner.js', import.meta.url))

function runFake(t, behavior, argv = ['cmd.exe', '/c', 'exit', '0'], envExtra = {}, policyExtra = {}, control = false) {
  const workspace = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-mxc-runner-fake-')))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const log = join(workspace, 'fake-wxc.log')
  const policy = {
    version: POLICY_VERSION,
    mode: 'read-only',
    workspaceRoot: workspace,
    readwritePaths: [],
    readonlyPaths: [workspace],
    ...policyExtra,
  }
  const env = { ...process.env, DSH_WXC_FAKE: behavior, DSH_WXC_FAKE_LOG: log, ...envExtra }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key]
  }
  const result = spawnSync(
    process.execPath,
    ['--import', hookUrl, runnerPath, '--policy', encodeRunnerPolicy(policy), '--', ...argv],
    {
      cwd: workspace,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      ...control
        // spawnSync does not accept Node's Windows-only 'overlapped' stdio
        // mode; this launch never exchanges control bytes before the fake
        // spawn rejection, so a plain inherited pipe is sufficient here.
        ? { stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', 'pipe'] }
        : {},
    },
  )
  assert.equal(result.error, undefined)
  const events = existsSync(log)
    ? readFileSync(log, 'utf8').trim().split(/\r?\n/u).filter(Boolean)
    : []
  return { result, events }
}

test('classifies a fake post-start wait failure as a lifecycle error, not a runner startup failure', {
  skip,
}, t => {
  const { result, events } = runFake(t, 'wait-reject-dispose-throw')
  assert.equal(result.status, 1)
  assert.equal(result.stdout, 'fake workload started\n')
  assert.equal(result.stderr, 'mxc: workload lifecycle error: fake wait exploded second line\n')
  assert.equal(result.stderr.includes('mxc-runner:'), false)
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
})

test('preserves the workload exit code when dispose throws after a normal wait', { skip }, t => {
  const { result, events } = runFake(t, 'dispose-throw')
  assert.equal(result.status, 7)
  assert.equal(result.stdout, 'fake workload started\n')
  assert.equal(result.stderr, '')
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
})

test('treats an invalid fake wait result as a lifecycle error instead of exit 0', { skip }, t => {
  const { result, events } = runFake(t, 'wait-invalid')
  assert.equal(result.status, 1)
  assert.equal(result.stdout, 'fake workload started\n')
  assert.equal(
    result.stderr,
    'mxc: workload lifecycle error: MXC workload wait returned an invalid exit code: undefined\n',
  )
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
})

test('keeps a fake spawn rejection in the runner startup-failure class', { skip }, t => {
  const { result, events } = runFake(t, 'spawn-reject')
  assert.equal(result.status, 127)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'mxc-runner: fake spawn refused second line\n')
  assert.deepEqual(events, ['probe', 'spawn'])
})

test('closes the inherited control socket when a fake control-mode spawn is rejected', { skip }, t => {
  const { result, events } = runFake(
    t,
    'spawn-reject',
    ['cmd.exe', '/c', 'exit', '0'],
    { DSH_SUBPROCESS_CONTROL: 'pipe' },
    {},
    true,
  )
  assert.equal(result.status, 127)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'mxc-runner: fake spawn refused second line\n')
  assert.deepEqual(events, ['probe', 'spawn'])
})

test('keeps a fake request-probe rejection in the runner startup-failure class', { skip }, t => {
  const { result, events } = runFake(t, 'probe-throw')
  assert.equal(result.status, 127)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'mxc-runner: MXC request probe failed: fake probe exploded second line\n')
  assert.deepEqual(events, ['probe'])
})

test('keeps a fake probe UI-capability failure in the runner startup-failure class', { skip }, t => {
  const { result, events } = runFake(t, 'probe-ui-unsupported')
  assert.equal(result.status, 127)
  assert.equal(result.stdout, '')
  assert.equal(
    result.stderr,
    'mxc-runner: MXC request probe cannot enforce required UI restriction canBlockClipboardRead\n',
  )
  assert.deepEqual(events, ['probe'])
})

test('rejects an empty required environment variable before probing MXC', { skip }, t => {
  const { result, events } = runFake(t, 'good', ['cmd.exe', '/c', 'echo', 'must-not-run'], {
    LOCALAPPDATA: '',
  })
  assert.equal(result.status, 127)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'mxc-runner: environment variable LOCALAPPDATA must not be empty\n')
  assert.deepEqual(events, [])
})

test('accepts a scrubbed PTC environment when the provider supplied Host LOCALAPPDATA', { skip }, t => {
  const { result, events } = runFake(
    t,
    'good',
    ['cmd.exe', '/c', 'echo', 'must-not-run'],
    { LOCALAPPDATA: undefined },
    { hostLocalAppData: 'C:\\Users\\tester\\AppData\\Local' },
  )
  assert.equal(result.status, 0)
  assert.equal(result.stdout, 'fake workload started\n')
  assert.equal(result.stderr, '')
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
})

test('kills a fake workload when a simulated signal arrives during spawn', { skip }, t => {
  const { result, events } = runFake(t, 'signal-during-spawn')
  assert.equal(result.status, 130)
  assert.equal(result.stdout, 'fake workload started\n')
  assert.equal(result.stderr, '')
  assert.deepEqual(events, ['probe', 'spawn', 'kill', 'wait', 'dispose'])
})

test('swallows a fake kill failure on a simulated signal and still forwards the workload exit', {
  skip,
}, t => {
  const { result, events } = runFake(t, 'signal-after-start-kill-throws')
  assert.equal(result.status, 6)
  assert.equal(result.stdout, 'fake workload started\n')
  assert.equal(result.stderr, '')
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'kill', 'dispose'])
})

test('forwards a workload exit 127 without adding the startup-failure signature', { skip }, t => {
  const { result, events } = runFake(t, 'exit-127')
  assert.equal(result.status, 127)
  assert.equal(result.stdout, 'fake workload started\n')
  assert.equal(result.stderr, '')
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
})

test('maps a fake wxc-exec dispatch failure envelope to the startup-failure class', { skip }, t => {
  for (const [mode, code, message, exitCode] of [
    ['dispatch-envelope', 'backend_error', 'fake launch failed', 127],
    ['dispatch-policy', 'policy_validation', 'fake policy refused', 127],
  ]) {
    const { result, events } = runFake(t, mode)
    assert.equal(result.status, exitCode)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /"error":\{"code":"(?:backend_error|policy_validation)"/u)
    assert.match(result.stderr, new RegExp(`^mxc-runner: ${code}: ${message}$`, 'mu'))
    assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
  }
})

test('does not classify a final line that is not a complete MXC envelope', { skip }, t => {
  for (const mode of ['envelope-not-final', 'workload-json-error', 'workload-diagnostic']) {
    const { result, events } = runFake(t, mode)
    assert.equal(result.status, mode === 'envelope-not-final'
      ? 4294967295
      : mode === 'workload-diagnostic' ? 3221225794 : 7)
    assert.equal(result.stderr.includes('mxc-runner:'), false)
    assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
  }
})

test('does not classify an error envelope on a zero exit', { skip }, t => {
  const { result, events } = runFake(t, 'envelope-exit-zero')
  assert.equal(result.status, 0)
  assert.match(result.stderr, /"code":"backend_error"/u)
  assert.equal(result.stderr.includes('mxc-runner:'), false)
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
})

test('maps a fake control-mode dispatch failure envelope to the startup-failure class', { skip }, t => {
  const { result, events } = runFake(
    t,
    'dispatch-envelope',
    ['cmd.exe', '/c', 'exit', '0'],
    { DSH_SUBPROCESS_CONTROL: 'pipe' },
    {},
    true,
  )
  assert.equal(result.status, 127)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /^mxc-runner: backend_error: fake launch failed$/mu)
  assert.match(result.stderr, /"code":"backend_error"/u)
  assert.deepEqual(events, ['probe', 'spawn', 'wait', 'dispose'])
})
