/**
 * In-container bridge for a DSH subprocess control channel.
 *
 * This script is the MXC workload when the runner detects
 * `DSH_SUBPROCESS_CONTROL=pipe`. It creates a real target process with a fresh
 * fd 7 control pipe and relays:
 *
 *   DSH -> target control : bridge stdin (raw) -> target fd 7
 *   target -> DSH control : target fd 7 -> framed bridge stderr
 *   target stderr         : target stderr -> framed bridge stderr
 *   target stdout         : target stdout -> raw bridge stdout
 *   bridge diagnostics    : framed bridge stderr
 *
 * The target's stdin is ignored, matching DSH's PTC worker launch and the fact
 * that the bridge's stdin carries the DSH control stream. Frames and their
 * decoder live in `control-frames.js`; the runner-side proxy is
 * `control-proxy.js`.
 */
import { spawn } from 'node:child_process'
import {
  CONTROL_FRAME_CONTROL,
  CONTROL_FRAME_STDERR,
  encodeControlFrame,
} from './control-frames.js'
import {
  SUBPROCESS_CONTROL_ENV,
  SUBPROCESS_CONTROL_MARKER,
} from './subprocess-control.js'
import { SESSION_TEMP_ENV, withSessionTempEnvironment } from './session-temp.js'

const TARGET_STDIO = [
  'ignore',
  'pipe',
  'pipe',
  'ignore',
  'ignore',
  'ignore',
  'ignore',
  // DSH creates its control pipe as an overlapped named pipe; Node's
  // `'overlapped'` stdio mode preserves that non-blocking Windows pipe
  // behavior for the target's fd 7. Plain 'pipe' handles can delay writes and
  // block end() while the peer is still reading.
  'overlapped',
]
const DIAGNOSTIC_PREFIX = 'mxc-control-bridge: '
const EXPECTED_PIPE_ERRORS = new Set(['EPIPE', 'ECONNRESET', 'ERR_STREAM_DESTROYED', 'EOF'])

/** @type {import('node:child_process').ChildProcess | undefined} */
let child
let finished = false
let stderrAvailable = true
let targetPausedForStderr = false

function isExpectedPipeError(error) {
  return error?.code !== undefined && EXPECTED_PIPE_ERRORS.has(error.code)
}

function closeStdin() {
  try {
    process.stdin.destroy()
  } catch {
    // The parent may already have closed its end of the control pipe.
  }
}

function finish(exitCode) {
  if (finished) return
  finished = true
  process.exitCode = Number.isInteger(exitCode) ? exitCode : 1
  closeStdin()
}

function writeFrame(type, payload) {
  if (!stderrAvailable) return false
  let frame
  try {
    frame = encodeControlFrame(type, payload)
  } catch {
    return false
  }
  try {
    return process.stderr.write(frame)
  } catch {
    stderrAvailable = false
    return false
  }
}

function writeDiagnostic(message) {
  if (!stderrAvailable) return
  const text = message.endsWith('\n') ? message : `${message}\n`
  writeFrame(CONTROL_FRAME_STDERR, Buffer.from(`${DIAGNOSTIC_PREFIX}${text}`, 'utf8'))
}

function pauseTargetForStderr() {
  if (targetPausedForStderr || child === undefined) return
  targetPausedForStderr = true
  try {
    child.stderr?.pause()
    child.stdio?.[7]?.pause()
  } catch {
    // The target may already be closed; close/error handling finishes the bridge.
  }
}

function resumeTargetAfterStderr() {
  if (!targetPausedForStderr) return
  targetPausedForStderr = false
  try {
    child?.stderr?.resume()
    child?.stdio?.[7]?.resume()
  } catch {
    // Target streams are gone; finish() follows from process/stream close.
  }
}

function reportFailure(error) {
  writeDiagnostic(error instanceof Error ? (error.stack ?? error.message) : String(error))
  try {
    child?.kill()
  } catch {
    // The target may already have exited.
  }
  finish(1)
}

process.on('uncaughtException', reportFailure)
process.on('unhandledRejection', reportFailure)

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
  const args = process.argv.slice(2)
  if (args[0] !== '--' || args.length < 2) {
    writeDiagnostic('expected `-- <target argv...>` after the bridge path')
    finish(1)
    return
  }
  const targetArgv = args.slice(1)
  let environment = {
    ...process.env,
    [SUBPROCESS_CONTROL_ENV]: SUBPROCESS_CONTROL_MARKER,
  }
  const tempDir = process.env[SESSION_TEMP_ENV]
  if (tempDir !== undefined) {
    try {
      environment = withSessionTempEnvironment(environment, tempDir)
    } catch (error) {
      writeDiagnostic(`invalid session temp: ${error instanceof Error ? error.message : String(error)}`)
      finish(1)
      return
    }
  }

  try {
    child = spawn(targetArgv[0], targetArgv.slice(1), {
      cwd: process.cwd(),
      env: environment,
      stdio: [...TARGET_STDIO],
      windowsHide: true,
    })
  } catch (error) {
    writeDiagnostic(`could not start target: ${error instanceof Error ? error.message : String(error)}`)
    finish(1)
    return
  }

  const control = child.stdio?.[7]
  if (child.stdout === null || child.stderr === null || control === undefined || control === null) {
    writeDiagnostic('target stdio pipes are unavailable')
    try {
      child.kill()
    } catch {
      // The target may not have started.
    }
    finish(1)
    return
  }

  child.once('error', error => {
    writeDiagnostic(`target start failed: ${error instanceof Error ? error.message : String(error)}`)
    finish(1)
  })
  child.once('close', (code, signal) => {
    if (signal !== null) {
      writeDiagnostic(`target was terminated by signal ${signal}`)
      finish(1)
      return
    }
    finish(code ?? 1)
  })

  // target stdout: raw bytes on bridge stdout.
  child.stdout.on('data', chunk => {
    let writable = true
    try {
      writable = process.stdout.write(chunk)
    } catch {
      writable = false
    }
    if (!writable) child.stdout.pause()
  })
  child.stdout.on('error', error => {
    if (!isExpectedPipeError(error)) {
      writeDiagnostic(`target stdout failed: ${error.message}`)
      finish(1)
    }
  })
  process.stdout.on('drain', () => {
    try {
      child?.stdout?.resume()
    } catch {
      // Stream is already closed.
    }
  })
  process.stdout.on('error', error => {
    if (!isExpectedPipeError(error)) {
      writeDiagnostic(`bridge stdout failed: ${error.message}`)
    }
    try {
      child?.kill()
    } catch {
      // Target may already be gone.
    }
    finish(1)
  })

  // target control and target stderr: frames on bridge stderr.
  control.on('data', chunk => {
    if (!writeFrame(CONTROL_FRAME_CONTROL, chunk)) pauseTargetForStderr()
  })
  control.on('error', error => {
    if (!isExpectedPipeError(error)) {
      writeDiagnostic(`target control pipe failed: ${error.message}`)
      finish(1)
    }
  })
  child.stderr.on('data', chunk => {
    if (!writeFrame(CONTROL_FRAME_STDERR, chunk)) pauseTargetForStderr()
  })
  child.stderr.on('error', error => {
    if (!isExpectedPipeError(error)) {
      writeDiagnostic(`target stderr failed: ${error.message}`)
      finish(1)
    }
  })
  process.stderr.on('drain', resumeTargetAfterStderr)
  process.stderr.on('error', error => {
    if (!isExpectedPipeError(error)) {
      writeDiagnostic(`bridge stderr failed: ${error.message}`)
    }
    stderrAvailable = false
    try {
      child?.kill()
    } catch {
      // Target may already be gone.
    }
    finish(1)
  })

  // DSH -> target control: raw bytes on bridge stdin, written to target fd 7.
  process.stdin.on('data', chunk => {
    if (control.destroyed || !control.writable) return
    let writable = true
    try {
      writable = control.write(chunk)
    } catch (error) {
      if (!isExpectedPipeError(error)) {
        writeDiagnostic(`target control write failed: ${error.message}`)
        finish(1)
      }
      return
    }
    if (!writable) process.stdin.pause()
  })
  process.stdin.on('end', () => {
    if (control.destroyed || !control.writable) return
    try {
      control.end()
    } catch {
      // The target may already have closed its control pipe.
    }
  })
  process.stdin.on('error', error => {
    if (!isExpectedPipeError(error)) {
      writeDiagnostic(`bridge control input failed: ${error.message}`)
      finish(1)
    }
  })
  control.on('drain', () => {
    try {
      process.stdin.resume()
    } catch {
      // The control input is already closed.
    }
  })
}

run()
