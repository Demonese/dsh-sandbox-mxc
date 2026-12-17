/**
 * Runner protocol constants shared by the DSH provider and the MXC runner.
 *
 * These are scaffold choices for the future implementation, not a stable public
 * API. Keep the provider's runner-failure rules aligned with the exit code and
 * stderr prefix the runner emits when it refuses a profile before starting the
 * workload.
 */

/** Exit code used when the runner fails before the wrapped command starts. */
export const RUNNER_FAILURE_EXIT = 127

/** Single-line stderr prefix that identifies runner-side failures. */
export const RUNNER_FAILURE_PREFIX = 'mxc-runner: '
