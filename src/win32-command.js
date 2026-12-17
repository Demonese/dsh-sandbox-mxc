/**
 * Windows command-line serialization for the MXC `command` string.
 *
 * MXC's ProcessContainer request takes one Windows command line, not an argv
 * array. DSH hands the provider exact argv tokens, so the runner must apply the
 * standard MS C runtime / `CommandLineToArgvW` quoting rules: quote tokens
 * containing whitespace or a double quote, double backslashes before an
 * embedded quote, and double trailing backslashes before the closing quote.
 * The first token (the program path) uses the same quoting; a path with spaces
 * must not be split by `CreateProcess`.
 */

/**
 * `CreateProcessW` limits a command line to 32,767 UTF-16 code units including
 * the terminating NUL; leave one unit of headroom.
 */
export const MAX_WINDOWS_COMMAND_LINE_CHARS = 32766

/**
 * Quote one argument using the MS C runtime rules.
 *
 * @param {string} argument - one argv token, already known not to contain NUL.
 * @returns {string} token text for the command line.
 */
function quoteArgument(argument) {
  if (argument.length === 0) return '""'
  if (!/[\s"]/u.test(argument)) return argument

  let quoted = '"'
  let backslashes = 0
  for (const character of argument) {
    if (character === '\\') {
      backslashes += 1
      continue
    }
    if (character === '"') {
      quoted += `${'\\'.repeat(backslashes * 2 + 1)}"`
      backslashes = 0
      continue
    }
    if (backslashes > 0) {
      quoted += '\\'.repeat(backslashes)
      backslashes = 0
    }
    quoted += character
  }
  quoted += `${'\\'.repeat(backslashes * 2)}"`
  return quoted
}

/**
 * Serialize an exact argv into an MXC `ContainerRequest.command`.
 *
 * @param {readonly string[]} argv - caller argv; `argv[0]` is the executable.
 * @returns {string} Windows command line.
 * @throws {TypeError} when the argv shape is invalid or contains NUL.
 * @throws {RangeError} when the serialized line exceeds the Windows limit.
 */
export function toWindowsCommandLine(argv) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new TypeError('command argv must be a non-empty array')
  }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (typeof token !== 'string') {
      throw new TypeError(`command argv[${index}] must be a string`)
    }
    if (token.includes('\0')) {
      throw new TypeError(`command argv[${index}] must not contain NUL`)
    }
  }
  if (argv[0].length === 0) {
    throw new TypeError('command argv[0] must name an executable')
  }

  const line = argv.map(quoteArgument).join(' ')
  if (line.length > MAX_WINDOWS_COMMAND_LINE_CHARS) {
    throw new RangeError(
      `serialized command line is ${line.length} UTF-16 code units; Windows allows at most ${MAX_WINDOWS_COMMAND_LINE_CHARS}`,
    )
  }
  return line
}
