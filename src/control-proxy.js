/**
 * Runner-side proxy for a DSH subprocess control channel.
 *
 * When the runner sees `DSH_SUBPROCESS_CONTROL=pipe`, the MXC workload is
 * `control-bridge.js` running with `stdio: 'pipes'`. This module connects the
 * inherited DSH control socket (fd 7) to the bridge's stdio:
 *
 *   DSH control (read)  -> bridge stdin (raw)
 *   bridge stdout (raw) -> runner stdout
 *   bridge stderr       -> framed target stderr / target control
 *   target control      -> DSH control (write)
 *
 * It also applies backpressure in both directions and makes sure target data
 * is drained before the control socket is closed. Closing the control socket
 * without waiting for DSH to close its end is deliberate: DSH learns that the
 * worker exited from this runner process exiting, so waiting for DSH first
 * would deadlock worker-exit handling.
 */
import {
  CONTROL_FRAME_CONTROL,
  ControlFrameDecoder,
} from './control-frames.js'

const EXPECTED_PIPE_ERRORS = new Set(['EPIPE', 'ECONNRESET', 'ERR_STREAM_DESTROYED', 'EOF'])
const CONTROL_FLUSH_TIMEOUT_MS = 2000

function isExpectedPipeError(error) {
  return error?.code !== undefined && EXPECTED_PIPE_ERRORS.has(error.code)
}

function safeKill(handle) {
  try {
    handle.kill()
  } catch {
    // The workload may already be settling; wait() still reports its outcome.
  }
}

/**
 * Run a control-mode MXC workload to completion.
 *
 * The handle remains owned by the runner, which disposes it after this
 * function settles. The control socket is closed here once all target output
 * and control traffic has been forwarded.
 *
 * @param {object} input
 * @param {{ standardInput: import('node:stream').Writable | null, standardOutput: import('node:stream').Readable | null, standardError: import('node:stream').Readable | null, wait: () => Promise<{exitCode: number}>, kill: () => void }} input.handle
 * @param {import('node:stream').Readable} [input.errorStream] - stream carrying bridge stderr frames; defaults to `handle.standardError`.
 * @param {import('node:net').Socket} input.controlSocket
 * @param {import('node:stream').Writable} [input.stdout]
 * @param {import('node:stream').Writable} [input.stderr]
 * @returns {Promise<{exitCode: number}>}
 */
export async function runBridgedWorkload({
  handle,
  controlSocket,
  errorStream = handle.standardError,
  stdout = process.stdout,
  stderr = process.stderr,
}) {
  const input = handle.standardInput
  const output = handle.standardOutput
  const errors = errorStream
  if (input === null || input === undefined || output === null || output === undefined || errors === null || errors === undefined) {
    try {
      controlSocket.destroy()
    } catch {
      // The socket may already be closed.
    }
    throw new Error('MXC process did not expose the stdio pipes required for the DSH subprocess control channel')
  }

  const decoder = new ControlFrameDecoder()
  const cleanupHandlers = []
  const listen = (emitter, event, handler) => {
    emitter.on(event, handler)
    cleanupHandlers.push(() => emitter.off(event, handler))
  }

  let outputEnded = false
  let errorEnded = false
  let outputBlocked = false
  let stderrBlocked = false
  let controlBlocked = false
  let errorsPaused = false
  let inputBlocked = false

  function writeStderrData(data) {
    let writable = true
    try {
      writable = stderr.write(data)
    } catch {
      writable = false
    }
    if (!writable) stderrBlocked = true
  }

  function writeControlData(data) {
    if (controlSocket.destroyed || controlSocket.writableEnded) return
    let writable = true
    try {
      writable = controlSocket.write(data)
    } catch {
      writable = false
    }
    if (!writable) controlBlocked = true
  }

  function pauseErrors() {
    if (errorsPaused || errorEnded) return
    errorsPaused = true
    errors.pause()
  }

  function resumeErrorsIfPossible() {
    if (!errorsPaused || errorEnded || stderrBlocked || controlBlocked) return
    errorsPaused = false
    errors.resume()
  }

  function dispatch(events) {
    for (const event of events) {
      if (event.kind === 'control') writeControlData(event.data)
      else writeStderrData(event.data)
    }
    if (stderrBlocked || controlBlocked) pauseErrors()
  }

  function flushDecoder() {
    const events = decoder.flush()
    if (events.length > 0) dispatch(events)
  }

  const outputDone = new Promise(resolve => {
    const done = () => {
      if (outputEnded) return
      outputEnded = true
      resolve()
    }
    listen(output, 'end', done)
    listen(output, 'close', done)
    listen(output, 'error', done)
  })

  const errorDone = new Promise(resolve => {
    const done = () => {
      if (errorEnded) return
      errorEnded = true
      resolve()
    }
    listen(errors, 'end', () => {
      flushDecoder()
      done()
    })
    listen(errors, 'close', () => {
      flushDecoder()
      done()
    })
    listen(errors, 'error', done)
  })

  // target stdout -> DSH stdout
  listen(output, 'data', chunk => {
    let writable = true
    try {
      writable = stdout.write(chunk)
    } catch {
      writable = false
    }
    if (!writable) {
      outputBlocked = true
      output.pause()
    }
  })
  listen(stdout, 'drain', () => {
    if (!outputBlocked) return
    outputBlocked = false
    output.resume()
  })

  // bridge stderr -> target stderr / DSH control
  listen(errors, 'data', chunk => {
    dispatch(decoder.push(chunk))
  })
  listen(stderr, 'drain', () => {
    stderrBlocked = false
    resumeErrorsIfPossible()
  })
  listen(controlSocket, 'drain', () => {
    controlBlocked = false
    resumeErrorsIfPossible()
  })

  // DSH control -> bridge stdin -> target fd 7
  function endInput() {
    if (input.destroyed || input.writableEnded) return
    try {
      input.end()
    } catch {
      // The bridge may already have closed its stdin.
    }
  }

  listen(controlSocket, 'data', chunk => {
    if (input.destroyed || input.writableEnded) return
    let writable = true
    try {
      writable = input.write(chunk)
    } catch (error) {
      if (!isExpectedPipeError(error)) {
        writeStderrData(Buffer.from(`mxc-control-proxy: control input failed: ${error.message}\n`, 'utf8'))
      }
      return
    }
    if (!writable) {
      inputBlocked = true
      controlSocket.pause()
    }
  })
  listen(input, 'drain', () => {
    if (!inputBlocked) return
    inputBlocked = false
    controlSocket.resume()
  })
  listen(input, 'error', error => {
    if (!isExpectedPipeError(error)) {
      writeStderrData(Buffer.from(`mxc-control-proxy: bridge stdin failed: ${error.message}\n`, 'utf8'))
    }
    inputBlocked = false
  })
  listen(controlSocket, 'end', endInput)
  listen(controlSocket, 'close', endInput)
  listen(controlSocket, 'error', error => {
    if (!isExpectedPipeError(error)) {
      writeStderrData(Buffer.from(`mxc-control-proxy: control socket failed: ${error.message}\n`, 'utf8'))
    }
    endInput()
  })

  // If DSH closes its output pipes while the workload is still running, stop
  // the workload instead of writing into a broken pipe forever.
  const onWriterError = () => {
    safeKill(handle)
  }
  stdout.on('error', onWriterError)
  stderr.on('error', onWriterError)

  let waitResult
  let waitError
  let waitFailed = false
  try {
    waitResult = await handle.wait()
  } catch (error) {
    waitFailed = true
    waitError = error
  }

  if (waitFailed) {
    cleanup()
    throw waitError
  }

  // A target can exit while MXC stdio pipes still hold buffered frames. Make
  // sure paused streams drain fully before waiting for their end.
  if (errorsPaused) {
    errorsPaused = false
    try {
      errors.resume()
    } catch {
      // Already closed.
    }
  }
  if (outputBlocked) {
    outputBlocked = false
    try {
      output.resume()
    } catch {
      // Already closed.
    }
  }

  await Promise.all([outputDone, errorDone])
  await closeControlSocket()
  cleanup()
  return waitResult

  async function closeControlSocket() {
    if (controlSocket.destroyed) return
    if (controlSocket.writableFinished) {
      controlSocket.destroy()
      return
    }
    await new Promise(resolve => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        resolve()
      }, CONTROL_FLUSH_TIMEOUT_MS)
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      controlSocket.once('error', done)
      controlSocket.once('close', done)
      controlSocket.once('finish', done)
      try {
        controlSocket.end()
      } catch {
        done()
      }
    })
    if (!controlSocket.destroyed) controlSocket.destroy()
  }

  function cleanup() {
    for (const remove of cleanupHandlers) remove()
    cleanupHandlers.length = 0
    if (!controlSocket.destroyed) {
      try {
        controlSocket.destroy()
      } catch {
        // Already closed.
      }
    }
  }
}
