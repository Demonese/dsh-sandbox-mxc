import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { findDshInstall, findDshRuntimeRoot } from './support/dsh-runtime.mjs'

const installDir = findDshInstall()
const runtimeRoot = findDshRuntimeRoot()
const skip = runtimeRoot === undefined
  ? 'DSH peer packages are unavailable (set DSH_INSTALL_DIR or install devDependencies)'
  : process.platform !== 'win32'
    ? 'Windows filesystem semantics required'
    : false

const hookUrl = pathToFileURL(fileURLToPath(new URL('./support/fake-wxc-hook.mjs', import.meta.url))).href
const scenarioPath = fileURLToPath(new URL('./support/provider-failure-scenario.mjs', import.meta.url))
const runnerPath = fileURLToPath(new URL('../runner.js', import.meta.url))
const repoPath = fileURLToPath(new URL('..', import.meta.url))

function runScenario(t, mode) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-mxc-provider-fake-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  const log = join(root, 'fake-wxc.log')
  const env = { ...process.env, DSH_WXC_FAKE_LOG: log }
  if (installDir !== undefined) env.DSH_INSTALL_DIR = installDir
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'dsh_wxc_fake') delete env[key]
  }

  const result = spawnSync(
    process.execPath,
    ['--import', hookUrl, scenarioPath, mode, workspace],
    { cwd: repoPath, env, encoding: 'utf8', windowsHide: true, timeout: 30000 },
  )
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  const output = JSON.parse(result.stdout.trim().split(/\r?\n/u).at(-1))
  const events = existsSync(log)
    ? readFileSync(log, 'utf8').trim().split(/\r?\n/u).filter(Boolean)
    : []
  return { output, events }
}

test('reports fake host preflight failures as SANDBOX_UNAVAILABLE and caches only success', {
  skip,
}, t => {
  const cases = [
    {
      mode: 'host-unsupported',
      message: /fake host is unsupported/u,
    },
    {
      mode: 'host-throw',
      message: /fake host probe exploded second line/u,
    },
    {
      mode: 'ui-unsupported',
      message: /cannot enforce required UI restriction canBlockInputInjection/u,
    },
  ]

  for (const entry of cases) {
    const { output, events } = runScenario(t, entry.mode)
    assert.equal(output.mode, entry.mode)
    assert.equal(output.firstError?.code, 'SANDBOX_UNAVAILABLE', `${entry.mode}: ${JSON.stringify(output.firstError)}`)
    assert.match(output.firstError.message, /Runner failure: /u)
    assert.match(output.firstError.message, entry.message)

    // The failure was not cached: the second call preflighted successfully.
    // The success was cached: the third call skipped preflight even though the
    // fake host had returned to the failing mode.
    assert.ok(output.second, `${entry.mode}: second confine should succeed`)
    assert.ok(output.third, `${entry.mode}: third confine should succeed from the host success cache`)
    assert.equal(output.second.argv[0], process.execPath)
    assert.equal(output.second.argv[1], runnerPath)
    assert.equal(output.second.argv[2], '--policy')
    assert.equal(output.second.argv[4], '--')
    assert.deepEqual(output.second.argv.slice(5), ['cmd.exe', '/c', 'exit', '0'])
    assert.deepEqual(output.third.argv, output.second.argv)
    assert.equal(output.second.enforcement, 'partial')
    assert.deepEqual(output.second.denialSignatures, [
      'access is denied',
      'access to the path',
      'permission denied',
      'operation not permitted',
    ])
    assert.deepEqual(output.second.runnerFailureRules, [{
      allowedExitCodes: [127],
      fatalSignatures: ['mxc-runner: '],
    }])
    assert.deepEqual(events, ['host-probe', 'host-probe'], entry.mode)
  }
})

test('coalesces concurrent cold host verification into one CLI probe', { skip }, t => {
  const { output, events } = runScenario(t, 'concurrent-good')
  assert.equal(output.mode, 'concurrent-good')
  assert.equal(output.argvs.length, 3)
  for (const argv of output.argvs) {
    assert.equal(argv[0], process.execPath)
    assert.equal(argv[1], runnerPath)
    assert.equal(argv[2], '--policy')
    assert.equal(argv[4], '--')
    assert.deepEqual(argv.slice(5), ['cmd.exe', '/c', 'exit', '0'])
  }
  assert.deepEqual(output.enforcements, ['partial', 'partial', 'partial'])
  assert.deepEqual(events, ['host-probe'])
})

test('shares a failed concurrent host verification, then retries and caches success', { skip }, t => {
  const { output, events } = runScenario(t, 'concurrent-failure')
  assert.equal(output.mode, 'concurrent-failure')
  assert.equal(output.errors.length, 3)
  for (const error of output.errors) {
    assert.ok(error, 'each concurrent caller must observe the shared failure')
    assert.equal(error.code, 'SANDBOX_UNAVAILABLE')
    assert.match(error.message, /Runner failure: /u)
    assert.match(error.message, /fake host is unsupported/u)
  }
  assert.equal(output.second.argv[1], runnerPath)
  assert.deepEqual(output.third.argv, output.second.argv)
  assert.equal(output.second.enforcement, 'partial')
  assert.deepEqual(events, ['host-probe', 'host-probe'])
})

test('validates the complete wrapped runner command line before host verification', { skip }, t => {
  const { output, events } = runScenario(t, 'wrapper-limit')
  assert.equal(output.mode, 'wrapper-limit')
  assert.ok(output.maxCallerLine < 32766)
  assert.equal(output.justFitsCallerLineLength, output.maxCallerLine)
  assert.equal(output.overCallerLineLength, output.maxCallerLine + 1)
  assert.ok(output.overCallerLineLength <= 32766, 'the caller-only line must still be within its own limit')
  assert.equal(output.overError?.name, 'RangeError')
  assert.match(output.overError.message, /32767 UTF-16 code units; Windows allows at most 32766/u)
  assert.equal(output.fittedWrapperLineLength, 32766)
  assert.deepEqual(events, ['host-probe'])
})

test('rejects an aborted caller without cancelling shared in-flight host verification', { skip }, t => {
  const { output, events } = runScenario(t, 'abort-during-verification')
  assert.equal(output.mode, 'abort-during-verification')
  assert.equal(output.results.length, 3)
  assert.equal(output.results[0].status, 'rejected')
  assert.equal(output.results[0].name, 'AbortError')
  for (const result of output.results.slice(1)) {
    assert.equal(result.status, 'fulfilled')
    assert.equal(result.enforcement, 'partial')
  }
  assert.deepEqual(events, ['host-probe'])
})