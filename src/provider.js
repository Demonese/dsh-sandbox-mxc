/**
 * MXC-backed `ctx.sandbox` provider skeleton.
 *
 * This file is the DSH seam adapter. It intentionally does not implement
 * Microsoft Execution Containers yet; every confined call fails closed with
 * `SANDBOX_UNAVAILABLE` until the TODOs below are filled in.
 *
 * Implementation outline:
 * 1. Validate and canonicalize the per-call SandboxPolicy.
 * 2. Map DSH's `read-only` / `workspace-write` policy onto an MXC
 *    ContainerRequest (filesystem grants, containment intent, timeout,
 *    network/UI defaults).
 * 3. Resolve or probe a usable MXC runtime; report unavailable instead of
 *    spawning unconfined.
 * 4. Return a runner argv (`node runner.js ... -- ...argv`) plus the
 *    enforcement, denial signatures, and runner-failure rules consumers need.
 * 5. Keep the runner failure rules in sync with `runner.js` and
 *    `src/contract.js`.
 *
 * `describe()` is intentionally inherited from `SandboxProvider` and returns
 * `undefined`: DSH's `SandboxRunner` union currently has no custom/MXC
 * identity, so this provider must not claim one of the built-in runners.
 */
import { SandboxProvider, SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'

/**
 * Custom sandbox provider for Windows. It replaces the built-in `windows-acl`
 * backend behind `ctx.sandbox`.
 */
export class MxcSandboxProvider extends SandboxProvider {
  /**
   * Wrap `argv` for confinement under `policy`.
   *
   * Skeleton behavior: fail closed. It never returns the original argv and
   * never falls back to another backend; the stock provider is disabled by
   * this bundle's patch.
   *
   * @param {readonly string[]} argv - exact argv the caller is about to spawn.
   * @param {import('@deepseek-ai/dsh-sandbox').SandboxPolicy} policy - per-call
   *   file-effect policy.
   * @param {AbortSignal} [signal] - cancellation while resolving the runner.
   * @returns {Promise<import('@deepseek-ai/dsh-sandbox').ConfinedArgv>} the
   *   wrapped argv and enforcement facts once implemented.
   */
  async confine(argv, policy, signal) {
    signal?.throwIfAborted()

    // TODO: replace this fail-closed stub with the MXC confinement path.
    throw new SandboxUnavailableError(
      policy.mode,
      'the @local/dsh-sandbox-mxc provider is a skeleton: the MXC backend is not implemented yet, so no command was started',
    )
  }
}

export default MxcSandboxProvider
