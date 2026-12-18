/**
 * Strict BaseContainer (T1) guard shared by the provider and runner.
 *
 * The project supports only MXC ProcessContainer running at the BaseContainer
 * isolation tier, without DACL augmentation and without falling back to any
 * other backend or tier. Checks occur at two boundaries:
 * - the provider verifies host support and backend discovery before returning a
 *   wrapped argv, so DSH can report SANDBOX_UNAVAILABLE;
 * - the runner probes every concrete request before launching, enforcing the
 *   selected tier, DACL-augmentation, BaseContainer API, and loopback facts
 *   that the actual workload would receive. This avoids paying the slow
 *   host-discovery cost twice per command while keeping launch-time fail-closed
 *   behavior against a changed or raced host.
 */
import { errorDetail } from './errors.js'

/** Required isolation tier. */
export const BASE_CONTAINER_TIER = 'base-container'

/** Required concrete MXC backend. */
export const PROCESS_CONTAINER_BACKEND = 'processcontainer'

/**
 * Capability required by the approved allow-all network mapping:
 * `ingress.hostLoopback: 'allow'`.
 */
export const HOST_LOOPBACK_CAPABILITY = 'ingressHostLoopbackAllow'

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
 * @param {unknown} capabilities - `UiCapabilitySupport` from the SDK probe.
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
 * Validate host platform-support facts.
 *
 * @param {unknown} support - result of `getPlatformSupport()`.
 * @returns {void}
 * @throws {BaseContainerGuardError} when BaseContainer is not the available tier.
 */
export function assertPlatformSupport(support) {
  if (support === null || typeof support !== 'object') {
    throw new BaseContainerGuardError('MXC platform support probe returned no result')
  }
  if (support.isSupported !== true) {
    throw new BaseContainerGuardError('MXC reports that this host is not supported')
  }
  if (!Array.isArray(support.availableMethods) || !support.availableMethods.includes(PROCESS_CONTAINER_BACKEND)) {
    throw new BaseContainerGuardError(
      `MXC host does not list the ${PROCESS_CONTAINER_BACKEND} available method`,
    )
  }
  if (support.isolationTier !== BASE_CONTAINER_TIER) {
    throw new BaseContainerGuardError(
      `MXC reports isolation tier ${JSON.stringify(support.isolationTier)}; only BaseContainer (${BASE_CONTAINER_TIER}) is supported`,
    )
  }
  // Informational probe warnings concern optional capabilities outside the
  // approved policy (currently identity-less loopback-proxy query failures).
  // Tier, DACL, API, loopback, and UI facts are enforced explicitly instead.
  assertUiCapabilities(support.uiCapabilities, 'MXC platform support')
}

/**
 * Validate backend discovery facts.
 *
 * @param {unknown} backends - result of `getAvailableBackends()`.
 * @returns {void}
 * @throws {BaseContainerGuardError} when ProcessContainer is missing, is not
 *   BaseContainer, or cannot enforce the approved loopback network policy.
 */
export function assertAvailableBackends(backends) {
  if (!Array.isArray(backends)) {
    throw new BaseContainerGuardError('MXC backend discovery returned no list')
  }
  const processContainers = backends.filter(entry => entry?.backend === PROCESS_CONTAINER_BACKEND)
  if (processContainers.length === 0) {
    throw new BaseContainerGuardError(`MXC does not offer the ${PROCESS_CONTAINER_BACKEND} backend`)
  }
  for (const backend of processContainers) {
    if (backend.tier !== BASE_CONTAINER_TIER) {
      throw new BaseContainerGuardError(
        `MXC ${PROCESS_CONTAINER_BACKEND} backend tier is ${JSON.stringify(backend.tier)}; only BaseContainer (${BASE_CONTAINER_TIER}) is supported`,
      )
    }
    if (!Array.isArray(backend.capabilities) || !backend.capabilities.includes(HOST_LOOPBACK_CAPABILITY)) {
      throw new BaseContainerGuardError(
        `MXC ${PROCESS_CONTAINER_BACKEND} backend lacks required capability ${HOST_LOOPBACK_CAPABILITY}`,
      )
    }
  }
}

/**
 * Validate a concrete request probe result.
 *
 * @param {unknown} result - result of `probe(request)`.
 * @returns {void}
 * @throws {BaseContainerGuardError} when the request would use a non-T1 tier,
 *   DACL augmentation, a missing BaseContainer API, or unsupported loopback.
 */
export function assertRequestProbe(result) {
  if (result === null || typeof result !== 'object') {
    throw new BaseContainerGuardError('MXC request probe returned no result')
  }
  if (result.error !== undefined && result.error !== null && result.error !== '') {
    throw new BaseContainerGuardError(`MXC request probe reported an error: ${errorDetail(result.error)}`)
  }
  if (result.tier !== BASE_CONTAINER_TIER) {
    throw new BaseContainerGuardError(
      `MXC request probe resolved tier ${JSON.stringify(result.tier)}; only BaseContainer (${BASE_CONTAINER_TIER}) is supported`,
    )
  }
  if (result.needsDaclAugmentation !== false) {
    throw new BaseContainerGuardError(
      'MXC request probe requires DACL augmentation or did not confirm it is unnecessary; only BaseContainer without DACL fallback is supported',
    )
  }
  const facts = result.probes
  if (facts === null || typeof facts !== 'object') {
    throw new BaseContainerGuardError('MXC request probe returned no capability facts')
  }
  if (facts.baseContainerApiPresent !== true) {
    throw new BaseContainerGuardError('MXC request probe reports that the BaseContainer API is not present')
  }
  if (facts.baseContainerSupportsIngressHostLoopbackAllow !== true) {
    throw new BaseContainerGuardError(
      'MXC request probe reports that BaseContainer host-loopback allow is unsupported',
    )
  }
  // `result.warnings` is operator-visible diagnostics for optional capabilities,
  // not a tier fact; the T1 and UI facts above are checked explicitly.
  assertUiCapabilities(facts.uiCapabilities, 'MXC request probe')
}

/**
 * Load the SDK lazily so a missing/incompatible runtime becomes a controlled
 * provider error or `mxc-runner:` startup failure instead of a module-load crash.
 *
 * @returns {Promise<Record<string, unknown>>} the MXC v1 API module.
 * @throws {BaseContainerGuardError} when the SDK cannot be loaded.
 */
export async function loadMxcSdk() {
  let sdk
  try {
    sdk = await import('@microsoft/mxc-sdk/v1')
  } catch (error) {
    throw new BaseContainerGuardError(`cannot load @microsoft/mxc-sdk/v1: ${errorDetail(error)}`)
  }
  if (typeof sdk?.getPlatformSupport !== 'function'
    || typeof sdk?.getAvailableBackends !== 'function'
    || typeof sdk?.probe !== 'function'
    || typeof sdk?.spawnWithExtendedOptions !== 'function') {
    throw new BaseContainerGuardError('@microsoft/mxc-sdk/v1 does not expose the required BaseContainer APIs')
  }
  return sdk
}

/**
 * Run host-level T1 checks through the SDK.
 *
 * @param {Record<string, unknown>} sdk - loaded MXC SDK module.
 * @param {NodeJS.Platform} [platform] - host platform override for tests.
 * @returns {{ support: unknown, backends: unknown }} raw facts that passed.
 * @throws {BaseContainerGuardError} when any host-level check fails.
 */
export function preflightBaseContainerHost(sdk, platform = process.platform) {
  if (platform !== 'win32') {
    throw new BaseContainerGuardError(`MXC BaseContainer is only available on Windows (host platform is ${platform})`)
  }
  if (typeof sdk?.getPlatformSupport !== 'function' || typeof sdk?.getAvailableBackends !== 'function') {
    throw new BaseContainerGuardError('MXC SDK does not expose host capability queries')
  }
  let support
  let backends
  try {
    support = sdk.getPlatformSupport()
    backends = sdk.getAvailableBackends()
  } catch (error) {
    throw new BaseContainerGuardError(`MXC host capability probe failed: ${errorDetail(error)}`)
  }
  assertPlatformSupport(support)
  assertAvailableBackends(backends)
  return { support, backends }
}

/**
 * Probe the concrete request through the SDK and enforce T1 facts.
 *
 * @param {Record<string, unknown>} sdk - loaded MXC SDK module.
 * @param {Record<string, unknown>} request - complete ContainerRequest.
 * @returns {unknown} the accepted probe output.
 * @throws {BaseContainerGuardError} when the probe throws or violates T1.
 */
export function probeBaseContainerRequest(sdk, request) {
  if (typeof sdk?.probe !== 'function') {
    throw new BaseContainerGuardError('MXC SDK does not expose a request probe')
  }
  let result
  try {
    result = sdk.probe(request)
  } catch (error) {
    throw new BaseContainerGuardError(`MXC request probe failed: ${errorDetail(error)}`)
  }
  assertRequestProbe(result)
  return result
}
