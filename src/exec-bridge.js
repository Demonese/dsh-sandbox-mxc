/**
 * Normal-mode in-container wrapper for a configured session temp directory.
 *
 * The wrapper is the MXC workload when the runner has a persistent session
 * temp directory and DSH did not request its control channel. It changes
 * TEMP/TMP/TMPDIR for the actual target to the persistent directory, which
 * PSEC no longer rewrites for descendants, then inherits stdio and relays the
 * target's exit code. Startup failures use the runner-failure contract so DSH
 * still recognizes that the target never ran.
 */
import { spawn } from 'node:child_process'
import { RUNNER_FAILURE_EXIT, RUNNER_FAILURE_PREFIX } from './contract.js'
import { SESSION_TEMP_ENV, withSessionTempEnvironment } from './session-temp.js'

/** @type {import('node:child_process').ChildProcess | undefined} */
let child
let finished = false

function finish(exitCode) {
  if (finished) return
  finished = true
  process.exitCode = Number.isInteger(exitCode) ? exitCode : 1
}

function fail(message, exitCode = RUNNER_FAILURE_EXIT) {
  try {
    process.stderr.write(`${RUNNER_FAILURE_PREFIX}exec bridge: ${message}\n`)
  } catch {
    // stderr may already be closed; the exit code is still meaningful.
  }
  finish(exitCode)
}

function targetArgv() {
  const args = process.argv.slice(2)
  if (args[0] !== '--' || args.length < 2) return undefined
  return args.slice(1)
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(signal, () => {
    try {
      child?.kill()
    } catch {
      // The target may already have exited.
    }
    finish(1)
  })
}

function run() {
  const argv = targetArgv()
  if (argv === undefined) {
    fail('expected `-- <target argv...>` after the bridge path')
    return
  }
  const tempDir = process.env[SESSION_TEMP_ENV]
  if (typeof tempDir !== 'string' || tempDir.length === 0) {
    fail(`missing ${SESSION_TEMP_ENV}`)
    return
  }

  let environment
  try {
    environment = withSessionTempEnvironment(process.env, tempDir)
  } catch (error) {
    fail(`invalid session temp: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  try {
    child = spawn(argv[0], argv.slice(1), {
      cwd: process.cwd(),
      env: environment,
      stdio: 'inherit',
      windowsHide: true,
    })
  } catch (error) {
    fail(`could not start target: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  child.once('error', error => {
    fail(`target start failed: ${error instanceof Error ? error.message : String(error)}`)
  })
  child.once('exit', (code, signal) => {
    if (signal !== null) {
      fail(`target was terminated by signal ${signal}`, 1)
      return
    }
    finish(code ?? 1)
  })
}

run()
