/**
 * Strict BaseContainer (T1) guard shared by the provider and runner.
 *
 * The project supports only MXC ProcessContainer running at the BaseContainer
 * isolation tier, without DACL augmentation and without falling back to any
 * other backend or tier. Checks occur at two boundaries:
 * - the provider verifies host support before returning a wrapped argv, so
 *   DSH can report SANDBOX_UNAVAILABLE;
 * - the runner probes every concrete request before launching, enforcing the
 *   selected tier, DACL-augmentation, BaseContainer API, and loopback facts
 *   that the actual workload would receive. A successful host probe is cached
 *   by the provider, while the runner probes each concrete launch config,
 *   keeping launch-time fail-closed behavior against a changed or raced host.
 *
 * Both probes run the bundled `wxc-exec.exe --probe`. The bundled CLI is the
 * ProcessContainer executor itself, so its tier and capability facts replace
 * the SDK's separate backend-discovery projection.
 */
import { errorDetail } from './errors.js'
import { probeWxc } from './wxc-exec.js'

/** Required isolation tier. */
export const BASE_CONTAINER_TIER = 'base-container'

/**
 * UI restrictions relied on by the fixed request `ui: { disable: false }`.
 * With `disable: false`, every omitted UI field defaults to denied (clipboard,
 * input injection, IME, desktop/system controls, external handles/atoms); the
 * host must be able to enforce all of them. An unobservable or false capability
 * would mean the approved default-deny UI posture cannot be guaranteed.
 */
export const REQUIRED_UI_CAPABILITIES = Object.freeze([
  'canBlockClipboardRead',
  'canBlockClipboardWrite',
  'canBlockInputInjection',
  'canBlockInputMethodChanges',
  'canBlockExternalUiObjects',
  'canBlockGlobalUiNamespace',
  'canBlockDesktopSwitching',
  'canBlockLogoffOrShutdown',
  'canBlockSystemParameterChanges',
  'canBlockDisplaySettingsChanges',
])

/** Raised when the host or a concrete request does not satisfy the T1 contract. */
export class BaseContainerGuardError extends Error {
  /**
   * @param {string} detail - single-line reason.
   */
  constructor(detail) {
    super(detail)
    this.name = 'BaseContainerGuardError'
  }
}

/**
 * Validate the portable UI-restriction capabilities that back the fixed
 * default-deny UI posture.
 *
 * @param {unknown} capabilities - `UiCapabilitySupport` from the CLI probe.
 * @param {string} source - diagnostic origin of the facts.
 * @returns {void}
 * @throws {BaseContainerGuardError} when any required capability is not true.
 */
function assertUiCapabilities(capabilities, source) {
  if (capabilities === null || typeof capabilities !== 'object' || Array.isArray(capabilities)) {
    throw new BaseContainerGuardError(`${source} did not report UI restriction capabilities`)
  }
  for (const capability of REQUIRED_UI_CAPABILITIES) {
    if (capabilities[capability] !== true) {
      throw new BaseContainerGuardError(
        `${source} cannot enforce required UI restriction ${capability}`,
      )
    }
  }
}

/**
 * Validate a concrete request probe result.
 *
 * @param {unknown} result - decoded `--probe` JSON.
 * @param {string} [source] - diagnostic origin of the facts.
 * @returns {void}
 * @throws {BaseContainerGuardError} when the request would use a non-T1 tier,
 *   DACL augmentation, a missing BaseContainer API, or unsupported loopback.
 */
export function assertRequestProbe(result, source = 'MXC request probe') {
  if (result === null || typeof result !== 'object') {
    throw new BaseContainerGuardError(`${source} returned no result`)
  }
  if (result.error !== undefined && result.error !== null && result.error !== '') {
    throw new BaseContainerGuardError(`${source} reported an error: ${errorDetail(result.error)}`)
  }
  if (result.tier !== BASE_CONTAINER_TIER) {
    throw new BaseContainerGuardError(
      `${source} resolved tier ${JSON.stringify(result.tier)}; only BaseContainer (${BASE_CONTAINER_TIER}) is supported`,
    )
  }
  if (result.needsDaclAugmentation !== false) {
    throw new BaseContainerGuardError(
      `${source} requires DACL augmentation or did not confirm it is unnecessary; only BaseContainer without DACL fallback is supported`,
    )
  }
  const facts = result.probes
  if (facts === null || typeof facts !== 'object') {
    throw new BaseContainerGuardError(`${source} returned no capability facts`)
  }
  if (facts.baseContainerApiPresent !== true) {
    throw new BaseContainerGuardError(`${source} reports that the BaseContainer API is not present`)
  }
  if (facts.baseContainerSupportsIngressHostLoopbackAllow !== true) {
    throw new BaseContainerGuardError(
      `${source} reports that BaseContainer host-loopback allow is unsupported`,
    )
  }
  // `result.warnings` is operator-visible diagnostics for optional capabilities,
  // not a tier fact; the T1 and UI facts above are checked explicitly.
  assertUiCapabilities(facts.uiCapabilities, source)
}

/**
 * Run host-level T1 checks through the bundled `wxc-exec.exe --probe`.
 *
 * @param {NodeJS.Platform} [platform] - host platform override for tests.
 * @param {typeof probeWxc} [probe] - probe function override for tests.
 * @returns {Record<string, unknown>} raw host probe facts that passed.
 * @throws {BaseContainerGuardError} when any host-level check fails.
 */
export function preflightBaseContainerHost(platform = process.platform, probe = probeWxc) {
  if (platform !== 'win32') {
    throw new BaseContainerGuardError(`MXC BaseContainer is only available on Windows (host platform is ${platform})`)
  }
  let result
  try {
    result = probe()
  } catch (error) {
    throw new BaseContainerGuardError(`MXC host probe failed: ${errorDetail(error)}`)
  }
  assertRequestProbe(result, 'MXC host probe')
  return result
}

/**
 * Probe a concrete one-shot config through `wxc-exec.exe --probe` and enforce
 * T1 facts.
 *
 * @param {Record<string, unknown>} config - exact wxc-exec one-shot config.
 * @param {typeof probeWxc} [probe] - probe function override for tests.
 * @returns {Record<string, unknown>} accepted probe output.
 * @throws {BaseContainerGuardError} when the probe fails or violates T1.
 */
export function probeBaseContainerRequest(config, probe = probeWxc) {
  let result
  try {
    result = probe(config)
  } catch (error) {
    throw new BaseContainerGuardError(`MXC request probe failed: ${errorDetail(error)}`)
  }
  assertRequestProbe(result)
  return result
}