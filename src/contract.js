/**
 * Runner protocol constants shared by the DSH provider and the MXC runner.
 *
 * Keep the provider's runner-failure rules aligned with the exit code and
 * stderr prefix the runner emits when it refuses a profile before starting the
 * workload. The denial signatures and partial-enforcement declaration describe
 * workload, and with a wxc-exec dispatch failure that the runner normalizes to
 * the same prefix and exit code. The denial signatures and
 * partial-enforcement declaration describe what a BaseContainer invocation
 * can honestly report to DSH consumers.
 */

/** Exit code used when the runner fails before the wrapped command starts. */
export const RUNNER_FAILURE_EXIT = 127

/** Single-line stderr prefix that identifies runner-side failures. */
export const RUNNER_FAILURE_PREFIX = 'mxc-runner: '

/**
 * BaseContainer leaves two DSH-visible gaps: host directories carrying the
 * implicit `ALL_APPLICATION_PACKAGES` write ACE, and the per-invocation
 * container temp/profile area that is writable even under `read-only`.
 */
export const ENFORCEMENT = 'partial'

/**
 * Windows denial dialect consumed by DSH (`matchesSignature`). MXC surfaces OS
 * error text, so these stock signatures plus the partial enforcement fact are
 * the appropriate classification vocabulary; a localized cmd.exe denial remains
 * a known limitation shared with the stock Windows backend.
 */
export const DENIAL_SIGNATURES = Object.freeze([
  'access is denied',
  'access to the path',
  'permission denied',
  'operation not permitted',
])

/**
 * Startup failures must be distinguishable from an ordinary workload exit 127
 * or from denials. DSH first gates on the allowed exit code, removes
 * informational lines, then matches fatal signatures in stderr.
 */
export const RUNNER_FAILURE_RULES = Object.freeze([
  Object.freeze({
    allowedExitCodes: Object.freeze([RUNNER_FAILURE_EXIT]),
    fatalSignatures: Object.freeze([RUNNER_FAILURE_PREFIX]),
  }),
])
