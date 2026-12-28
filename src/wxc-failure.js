/**
 * Interpret a finished direct `wxc-exec` invocation.
 *
 * wxc-exec's one-shot CLI contract reports a dispatch failure (the request or
 * the process launch failed, rather than the workload exiting on its own) as a
 * typed error exit (1 for a refused request, 0xFFFFFFFF for a host or runtime
 * fault, the unsigned form of -1) whose final non-empty stderr line is a
 * complete `{"error": {"code": ..., "message": ...}}` envelope. The runner
 * maps that back to its own startup-failure contract so DSH keeps classifying the
 * invocation as SANDBOX_UNAVAILABLE without knowing wxc-exec's JSON dialect.
 *
 * A workload that exits on its own can also attract a diagnostic envelope
 * (for example wxc-exec's STATUS_DLL_INIT_FAILED guidance) with an exit status
 * other than 1 or 0xFFFFFFFF; that case is forwarded unchanged. Because
 * classification uses only the exit status and stderr, a workload that exits
 * with 1 or 0xFFFFFFFF and ends stderr with the same envelope is classified as
 * a dispatch failure.
 *
 * Normal-mode stderr is relayed byte-for-byte while its final line is tracked,
 * and control-mode stderr is tapped before the control-frame decoder sees it.
 */
import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

/** Closed MXC error-code vocabulary carried by a CLI error envelope. */
const WXC_ERROR_CODES = new Set([
  'malformed_request',
  'unsupported_containment',
  'unsupported_phase',
  'backend_unavailable',
  'malformed_id',
  'stale_id',
  'not_provisioned',
  'not_started',
  'already_started',
  'already_stopped',
  'policy_validation',
  'backend_error',
])

/** Bound for the retained stderr line; a longer final line is not classified. */
export const MAX_WXC_STDERR_LINE_CHARS = 256 * 1024

/** wxc-exec exit statuses produced by its own typed error paths. */
const WXC_DISPATCH_FAILURE_EXIT_CODES = new Set([1, 0xFFFFFFFF])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Track the final non-empty line of a byte stream.
 *
 * Only one line is retained at a time, and an over-long line is dropped
 * instead of growing without bound. Chunks may split a line or a UTF-8
 * sequence anywhere.
 *
 * @param {number} [maxChars] - maximum retained characters for one line.
 * @returns {{ push: (chunk: Buffer | string) => void, end: () => void, finalLine: () => string | undefined }} tracker.
 */
export function createWxcStderrLineTracker(maxChars = MAX_WXC_STDERR_LINE_CHARS) {
  const decoder = new StringDecoder('utf8')
  let current = ''
  let currentOverflow = false
  let currentHasContent = false
  let lastNonEmpty

  const append = text => {
    if (text.length === 0) return
    if (!currentHasContent && /\S/u.test(text)) currentHasContent = true
    if (currentOverflow) return
    if (current.length + text.length > maxChars) {
      current = ''
      currentOverflow = true
      return
    }
    current += text
  }

  const finishLine = () => {
    if (!currentOverflow) {
      const line = current.trim()
      if (line.length > 0) lastNonEmpty = line
    } else if (currentHasContent) {
      // The over-long final line supersedes whatever came before it.
      lastNonEmpty = undefined
    }
    current = ''
    currentOverflow = false
    currentHasContent = false
  }

  const pushText = text => {
    let start = 0
    let newline = text.indexOf('\n')
    while (newline !== -1) {
      append(text.slice(start, newline))
      finishLine()
      start = newline + 1
      newline = text.indexOf('\n', start)
    }
    append(text.slice(start))
  }

  return {
    push(chunk) {
      pushText(decoder.write(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
    },
    end() {
      pushText(decoder.end())
      finishLine()
    },
    finalLine() {
      return lastNonEmpty
    },
  }
}

/**
 * Parse the final stderr line as a complete MXC error envelope.
 *
 * The code must belong to MXC's closed error-code vocabulary, which keeps an
 * arbitrary workload JSON object with `error.code`/`error.message` from being
 * mistaken for a dispatch failure.
 *
 * @param {string | undefined} line - candidate final line without a trailing newline.
 * @returns {{ code: string, message: string } | undefined} parsed envelope.
 */
export function parseWxcDispatchFailure(line) {
  if (typeof line !== 'string') return undefined
  const trimmed = line.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined
  let value
  try {
    value = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (!isRecord(value)) return undefined
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== 'error') return undefined
  const error = value.error
  if (!isRecord(error)) return undefined
  if (typeof error.code !== 'string' || !WXC_ERROR_CODES.has(error.code)) return undefined
  if (typeof error.message !== 'string') return undefined
  return { code: error.code, message: error.message }
}

/**
 * Classify a finished wxc-exec result as a dispatch failure when applicable.
 *
 * Only exit statuses 1 and 0xFFFFFFFF qualify. Classification is based solely
 * on the exit status and final stderr line, so a workload that exits with one
 * of these statuses and emits the same envelope is indistinguishable from a
 * dispatch failure.
 *
 * @param {unknown} exitCode - wxc-exec's numeric exit code.
 * @param {string | undefined} finalLine - final non-empty stderr line.
 * @returns {{ code: string, message: string } | undefined} dispatch failure, if any.
 */
export function classifyWxcDispatchFailure(exitCode, finalLine) {
  if (!WXC_DISPATCH_FAILURE_EXIT_CODES.has(exitCode)) return undefined
  return parseWxcDispatchFailure(finalLine)
}

/**
 * Tap a wxc-exec stderr stream for control-mode frame decoding.
 *
 * The returned Transform passes every byte through unchanged while tracking
 * the final line for dispatch-failure classification.
 *
 * @param {number} [maxChars] - maximum retained characters for one line.
 * @returns {{ stream: Transform, finalLine: () => string | undefined }} tap.
 */
export function createWxcStderrTap(maxChars = MAX_WXC_STDERR_LINE_CHARS) {
  const tracker = createWxcStderrLineTracker(maxChars)
  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      tracker.push(chunk)
      callback(null, chunk)
    },
    flush(callback) {
      tracker.end()
      callback()
    },
  })
  return {
    stream,
    finalLine() {
      return tracker.finalLine()
    },
  }
}

/**
 * Relay normal-mode wxc-exec stderr while tracking its final line.
 *
 * Bytes are forwarded as they arrive. Backpressure pauses the source until the
 * destination drains; a broken destination stops forwarding but the source is
 * still drained so the workload cannot block on a full pipe.
 *
 * @param {import('node:stream').Readable} source - wxc-exec stderr.
 * @param {import('node:stream').Writable} [target] - runner stderr.
 * @returns {{ done: Promise<void>, finalLine: () => string | undefined }} relay state.
 */
export function relayWxcStderr(source, target = process.stderr) {
  const tracker = createWxcStderrLineTracker()
  let blocked = false
  let sinkFailed = false
  let finish
  const done = new Promise(resolve => {
    let settled = false
    finish = () => {
      if (settled) return
      settled = true
      source.off('data', onData)
      source.off('end', finish)
      source.off('close', finish)
      source.off('error', finish)
      target.off('drain', onDrain)
      target.off('error', onTargetError)
      tracker.end()
      resolve()
    }
    const onData = chunk => {
      tracker.push(chunk)
      if (sinkFailed) return
      let writable = true
      try {
        writable = target.write(chunk)
      } catch {
        sinkFailed = true
        writable = true
      }
      if (!writable && !sinkFailed) {
        blocked = true
        source.pause()
      }
    }
    const onDrain = () => {
      if (!blocked) return
      blocked = false
      source.resume()
    }
    const onTargetError = () => {
      sinkFailed = true
      if (blocked) {
        blocked = false
        source.resume()
      }
    }
    source.on('data', onData)
    source.once('end', finish)
    source.once('close', finish)
    source.once('error', finish)
    target.on('drain', onDrain)
    target.on('error', onTargetError)
    if (source.readableEnded || source.destroyed) finish()
  })
  return {
    done,
    finalLine() {
      return tracker.finalLine()
    },
  }
}
