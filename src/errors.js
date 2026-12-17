/**
 * Convert an arbitrary thrown value into one bounded, single-line detail.
 *
 * Runner stderr is line-oriented (the fatal prefix must identify a runner
 * failure line), and MXC errors can carry multi-line native diagnostics and
 * path-bearing `details`. Keep only the error code and message, normalize
 * whitespace, and cap the length so diagnostics neither break the runner
 * protocol nor dump structured native details into tool output.
 *
 * @param {unknown} error - thrown value or diagnostic string.
 * @param {number} [maxLength] - maximum characters in the returned detail.
 * @returns {string} non-empty single-line description.
 */
export function errorDetail(error, maxLength = 512) {
  let text
  if (typeof error === 'string') {
    text = error
  } else if (error !== null && typeof error === 'object') {
    const code = typeof error.code === 'string' && error.code.length > 0 ? error.code : undefined
    const message = typeof error.message === 'string' ? error.message : String(error)
    text = code === undefined || message.includes(code) ? message : `${code}: ${message}`
  } else {
    text = String(error)
  }
  const oneLine = text.replace(/\s+/gu, ' ').trim() || 'unknown error'
  return oneLine.length > maxLength ? `${oneLine.slice(0, Math.max(0, maxLength - 1))}…` : oneLine
}
