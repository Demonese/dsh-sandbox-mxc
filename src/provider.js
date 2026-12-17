/**
 * MXC-backed `ctx.sandbox` provider.
 *
 * This file is the DSH seam adapter. Each confined call:
 * 1. validates and maps the per-call DSH policy to a concrete BaseContainer
 *    filesystem policy (ambient read; workspace and extra roots writable);
 * 2. verifies host-level BaseContainer (T1) availability, reporting
 *    `SANDBOX_UNAVAILABLE` instead of ever spawning unconfined (successful
 *    host verification is cached for the process; the runner still probes
 *    every concrete request, and failures are never cached);
 * 3. returns a runner argv (`node runner.js --policy ... -- <argv...>`) plus
 *    the partial-enforcement fact, Windows denial signatures, and startup
 *    failure rules DSH consumers need.
 *
 * `describe()` is intentionally inherited from `SandboxProvider` and returns
 * `undefined`: DSH's `SandboxRunner` union currently has no custom/MXC
 * identity, so this provider must not claim one of the built-in runners.
 */
import { fileURLToPath } from 'node:url'
import { SandboxProvider, SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'
import { DENIAL_SIGNATURES, ENFORCEMENT, RUNNER_FAILURE_RULES } from './contract.js'
import { errorDetail } from './errors.js'
import { buildRunnerPolicy } from './policy.js'
import { POLICY_FLAG, encodeRunnerPolicy } from './runner-policy.js'
import { loadMxcSdk, preflightBaseContainerHost } from './t1.js'
import { toWindowsCommandLine } from './win32-command.js'

const runnerPath = fileURLToPath(new URL('../runner.js', import.meta.url))

/**
 * Whether this process already passed the expensive host capability probe.
 * Host support is process-wide, and Cordis may invoke provider methods with a
 * fresh receiver wrapper, so a module-level flag is the stable cache location.
 * Only success is cached; the runner probes every concrete request.
 */
let hostVerified = false

/**
 * Custom sandbox provider for Windows. It replaces the built-in `windows-acl`
 * backend behind `ctx.sandbox`.
 */
export class MxcSandboxProvider extends SandboxProvider {
  /**
   * Wrap `argv` for confinement under `policy`.
   *
   * It never returns the original argv and never falls back to another backend;
   * the stock provider is disabled by this bundle's patch. Invalid policies or
   * unavailable BaseContainer hosts fail before any workload can start.
   *
   * @param {readonly string[]} argv - exact argv the caller is about to spawn.
   * @param {import('@deepseek-ai/dsh-sandbox').SandboxPolicy} policy - per-call
   *   file-effect policy.
   * @param {AbortSignal} [signal] - cancellation while resolving the runner.
   * @returns {Promise<import('@deepseek-ai/dsh-sandbox').ConfinedArgv>} the
   *   wrapped argv and enforcement facts.
   */
  async confine(argv, policy, signal) {
    signal?.throwIfAborted()

    const mode = policy?.mode
    if (mode !== 'read-only' && mode !== 'workspace-write') {
      throw new TypeError('MXC provider only supports read-only and workspace-write policies')
    }

    // Validate argv (shape, NUL, Windows command-line length) before probing or
    // launching anything. The runner performs the same conversion again.
    toWindowsCommandLine(argv)

    const payload = buildRunnerPolicy(policy)
    const encodedPolicy = encodeRunnerPolicy(payload)

    if (!hostVerified) {
      let sdk
      try {
        sdk = await loadMxcSdk()
      } catch (error) {
        signal?.throwIfAborted()
        throw new SandboxUnavailableError(mode, errorDetail(error))
      }
      signal?.throwIfAborted()
      try {
        preflightBaseContainerHost(sdk)
      } catch (error) {
        signal?.throwIfAborted()
        throw new SandboxUnavailableError(mode, errorDetail(error))
      }
      hostVerified = true
    }
    signal?.throwIfAborted()

    return {
      argv: [process.execPath, runnerPath, POLICY_FLAG, encodedPolicy, '--', ...argv],
      enforcement: ENFORCEMENT,
      denialSignatures: [...DENIAL_SIGNATURES],
      runnerFailureRules: RUNNER_FAILURE_RULES.map(rule => ({
        allowedExitCodes: [...rule.allowedExitCodes],
        fatalSignatures: [...rule.fatalSignatures],
      })),
    }
  }
}

export default MxcSandboxProvider
