/**
 * MXC-backed `ctx.sandbox` provider.
 *
 * This file is the DSH seam adapter. Each confined call:
 * 1. validates and maps the per-call DSH policy to a concrete BaseContainer
 *    filesystem policy (ambient read; workspace and extra roots writable);
 * 2. reads the Host's LOCALAPPDATA at that call as a runner fallback for
 *    consumers that scrub it (notably PTC `code run` workers);
 * 3. verifies host-level BaseContainer (T1) availability, reporting
 *    `SANDBOX_UNAVAILABLE` instead of ever spawning unconfined (successful
 *    host verification is cached for the process; the runner still probes
 *    every concrete request, and failures are never cached);
 * 4. returns a runner argv (`node runner.js --policy ... -- <argv...>`) plus
 *    the partial-enforcement fact, Windows denial signatures, and startup
 *    failure rules DSH consumers need.
 *
 * `describe()` is intentionally inherited from `SandboxProvider` and resolves
 * to `undefined`: DSH's `SandboxRunner` union currently has no custom/MXC
 * identity, so this provider must not claim one of the built-in runners.
 */
import { fileURLToPath } from 'node:url'
import { SandboxPreparationError, SandboxProvider, SandboxUnavailableError } from '@deepseek-ai/dsh-sandbox'
import { DENIAL_SIGNATURES, ENFORCEMENT, RUNNER_FAILURE_RULES } from './contract.js'
import { errorDetail } from './errors.js'
import { withHostLocalAppData } from './local-app-data.js'
import { buildRunnerPolicy } from './policy.js'
import { POLICY_FLAG, encodeRunnerPolicy } from './runner-policy.js'
import { preflightBaseContainerHost } from './base-container.js'
import { toWindowsCommandLine } from './win32-command.js'
import { alignSandboxPolicyPrompt } from './prompt.js'
import {
  assertSessionTempOutsideWorkspace,
  ensureSessionTempDirectory,
  resolveSessionTempRoot,
} from './session-temp.js'

const runnerPath = fileURLToPath(new URL('../runner.js', import.meta.url))

/**
 * Whether this process already passed the host capability probe.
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
   * Register the provider and its model-prompt alignment listener.
   * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
   * @param {{ sessionTempRoot?: string }} [config] - plugin configuration.
   */
  constructor(ctx, config = {}) {
    super(ctx)
    this.sessionTempRoot = resolveSessionTempRoot(config?.sessionTempRoot)
    ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      return alignSandboxPolicyPrompt(await next())
    }, { prepend: true })
  }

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
   * @param {AbortSignal} [signal] - abort signal checked before validation and
   *   probing; the synchronous wxc-exec probe cannot be interrupted.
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

    // Read on every confine(): an environment scrub affects only the spawned
    // consumer process, while the Host's process.env stays authoritative for
    // values that must survive into the runner (PTC code run workers drop
    // LOCALAPPDATA from their startup environment).
    const payload = withHostLocalAppData(buildRunnerPolicy(policy))
    if (this.sessionTempRoot !== undefined && typeof policy.sessionId === 'string' && policy.sessionId.length > 0) {
      let sessionTempDir
      try {
        sessionTempDir = ensureSessionTempDirectory(this.sessionTempRoot, policy.sessionId)
      } catch (error) {
        throw new SandboxPreparationError(
          `sandbox-mxc: could not prepare the per-session temp directory under ${JSON.stringify(this.sessionTempRoot)}: ${errorDetail(error)}`,
          'SANDBOX_PREPARATION_FAILED',
          { cause: error },
        )
      }
      try {
        assertSessionTempOutsideWorkspace(sessionTempDir, payload.workspaceRoot)
      } catch (error) {
        throw new SandboxPreparationError(
          `sandbox-mxc: the per-session temp directory ${JSON.stringify(sessionTempDir)} must be outside the session workspace ${JSON.stringify(payload.workspaceRoot)}: ${errorDetail(error)}`,
          'SANDBOX_INVALID_TEMP_ROOT',
          { cause: error },
        )
      }
      payload.sessionTempDir = sessionTempDir
    }
    const encodedPolicy = encodeRunnerPolicy(payload)
    // DSH spawns the wrapper line, not the caller argv alone. Verify the
    // complete line after adding node, runner.js, and the encoded policy; the
    // caller-argv check above cannot catch wrapper overhead. Doing this before
    // host verification avoids paying the MXC probe for a call that can only
    // fail at spawn with ENAMETOOLONG.
    const wrappedArgv = [process.execPath, runnerPath, POLICY_FLAG, encodedPolicy, '--', ...argv]
    toWindowsCommandLine(wrappedArgv)

    if (!hostVerified) {
      try {
        preflightBaseContainerHost()
        hostVerified = true
      } catch (error) {
        throw new SandboxUnavailableError(mode, errorDetail(error))
      }
    }

    return {
      argv: wrappedArgv,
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
