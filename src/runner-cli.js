/**
 * Runner invocation parsing.
 *
 * Exact interface:
 *   node runner.js --policy <base64url-json> -- <caller argv...>
 *
 * Everything after the first `--` is the caller's exact argv, so caller tokens
 * that look like runner flags are never interpreted by the runner.
 */
import { POLICY_FLAG } from './runner-policy.js'

/** Raised for malformed runner invocations before any workload might start. */
export class RunnerInvocationError extends Error {
  /**
   * @param {string} detail - single-line reason.
   */
  constructor(detail) {
    super(detail)
    this.name = 'RunnerInvocationError'
  }
}

/**
 * Parse runner CLI arguments.
 *
 * @param {readonly string[]} args - arguments after the runner script path.
 * @returns {{ encodedPolicy: string, argv: string[] }} parsed invocation.
 * @throws {RunnerInvocationError} when the shape is not the exact interface.
 */
export function parseRunnerArguments(args) {
  if (!Array.isArray(args) || args.length < 3) {
    throw new RunnerInvocationError(`expected "${POLICY_FLAG} <payload> -- <command...>"`)
  }
  if (args[0] !== POLICY_FLAG) {
    throw new RunnerInvocationError(`expected ${POLICY_FLAG} as the first runner argument`)
  }
  const encodedPolicy = args[1]
  if (typeof encodedPolicy !== 'string' || encodedPolicy.length === 0) {
    throw new RunnerInvocationError('runner policy argument must be a non-empty string')
  }
  if (args[2] !== '--') {
    throw new RunnerInvocationError('expected "--" between the runner policy and the command argv')
  }
  const argv = args.slice(3)
  if (argv.length === 0) {
    throw new RunnerInvocationError('missing command argv after "--"')
  }
  for (let index = 0; index < argv.length; index += 1) {
    if (typeof argv[index] !== 'string') {
      throw new RunnerInvocationError('command argv must contain only strings')
    }
  }
  return { encodedPolicy, argv: [...argv] }
}
