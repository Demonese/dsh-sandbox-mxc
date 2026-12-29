/**
 * Filter the bundled `wxc-exec --probe` result down to the process-container
 * and BaseContainer facts shown by the plugin settings page.
 *
 * The filter is deliberate: fields describing other backends (isolation
 * session, Hyperlight) and legacy AppContainer/BFS compatibility fields stay
 * inside the Host and are never sent to the browser. Only the facts the
 * ProcessContainer + BaseContainer path can use are copied.
 */
import { BASE_CONTAINER_TIER, REQUIRED_UI_CAPABILITIES } from './base-container.js'
import { errorDetail } from './errors.js'
import { probeWxc, probeWxcAsync } from './wxc-exec.js'

/** Exact Fetch route used by the browser settings page. */
export const SUPPORT_STATUS_PATH = '/api/sandbox-mxc/support-status'

/** BaseContainer boolean facts retained for the settings page. */
const BASE_CONTAINER_FIELDS = Object.freeze([
  'baseContainerApiPresent',
  'nativeCaptureAvailable',
  'baseContainerSupportsDenyPaths',
  'baseContainerSupportsEnumeratePaths',
  'baseContainerSupportsIngressHostLoopbackAllow',
  'baseContainerSupportsIdentitylessLoopbackProxy',
])

const REQUIRED_FIELDS = Object.freeze([
  'baseContainerApiPresent',
  'baseContainerSupportsIngressHostLoopbackAllow',
])

function booleanOrUndefined(value) {
  return typeof value === 'boolean' ? value : undefined
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function failedChecks() {
  return {
    tier: false,
    daclAugmentation: false,
    baseContainerApi: false,
    hostLoopbackIngress: false,
    uiCapabilities: false,
  }
}

function probeFailureStatus(error, now) {
  return {
    status: 'error',
    checkedAt: now().toISOString(),
    error: errorDetail(error),
    warnings: [],
    checks: failedChecks(),
  }
}

/** Copy only the retained probe fields, preserving the absence of a fact. */
function filterFacts(result) {
  if (!isObject(result.probes)) return undefined
  const probes = result.probes
  const facts = {}
  for (const field of BASE_CONTAINER_FIELDS) {
    const value = booleanOrUndefined(probes[field])
    if (value !== undefined) facts[field] = value
  }
  const uiCapabilities = {}
  if (isObject(probes.uiCapabilities)) {
    for (const capability of REQUIRED_UI_CAPABILITIES) {
      const value = booleanOrUndefined(probes.uiCapabilities[capability])
      if (value !== undefined) uiCapabilities[capability] = value
    }
  }
  facts.uiCapabilities = uiCapabilities
  return facts
}

/**
 * Build the JSON-safe support status used by the settings page.
 *
 * @param {unknown} result - decoded `wxc-exec --probe` JSON.
 * @param {{ now?: () => Date }} [options] - clock override for tests.
 * @returns {Record<string, unknown>} filtered facts, required checks, and status.
 */
export function buildSupportStatus(result, { now = () => new Date() } = {}) {
  const checkedAt = now().toISOString()
  const checks = failedChecks()
  if (!isObject(result)) {
    return { status: 'error', checkedAt, error: 'probe returned no result', warnings: [], checks }
  }
  const ownError = result.error !== undefined && result.error !== null && result.error !== ''
    ? errorDetail(result.error)
    : undefined
  const facts = filterFacts(result)
  const tier = typeof result.tier === 'string' ? result.tier : undefined
  const needsDaclAugmentation = booleanOrUndefined(result.needsDaclAugmentation)
  const warnings = Array.isArray(result.warnings)
    ? result.warnings.filter(warning => typeof warning === 'string')
    : []
  const probes = facts ?? {}
  const uiCapabilities = isObject(probes.uiCapabilities) ? probes.uiCapabilities : {}
  checks.tier = tier === BASE_CONTAINER_TIER
  checks.daclAugmentation = needsDaclAugmentation === false
  checks.baseContainerApi = probes.baseContainerApiPresent === true
  checks.hostLoopbackIngress = probes.baseContainerSupportsIngressHostLoopbackAllow === true
  checks.uiCapabilities = REQUIRED_UI_CAPABILITIES.every(capability => uiCapabilities[capability] === true)
  const required = Object.values(checks).every(Boolean)
  const status = ownError !== undefined ? 'error' : required ? 'supported' : 'unsupported'
  const filtered = {
    ...(tier === undefined ? {} : { tier }),
    ...(needsDaclAugmentation === undefined ? {} : { needsDaclAugmentation }),
    ...(facts ?? {}),
  }
  return {
    status,
    checkedAt,
    ...(ownError === undefined ? {} : { error: ownError }),
    warnings,
    facts: filtered,
    checks,
  }
}

/**
 * Run a synchronous host probe and turn both its result and failures into the settings
 * page response. Probe failures are reported as data, not thrown.
 *
 * @param {typeof probeWxc} [probe] - probe function override for tests.
 * @param {{ now?: () => Date }} [options] - clock override for tests.
 * @returns {Record<string, unknown>} support status JSON.
 */
export function probeSupportStatus(probe = probeWxc, { now = () => new Date() } = {}) {
  let result
  try {
    result = probe()
  } catch (error) {
    return probeFailureStatus(error, now)
  }
  return buildSupportStatus(result, { now })
}

/**
 * Run an asynchronous host probe and turn both its result and failures into
 * the settings page response. Probe failures are reported as data, not thrown.
 *
 * @param {() => Record<string, unknown> | Promise<Record<string, unknown>>} [probe] - probe function override for tests.
 * @param {{ now?: () => Date }} [options] - clock override for tests.
 * @returns {Promise<Record<string, unknown>>} support status JSON.
 */
export async function probeSupportStatusAsync(probe = probeWxcAsync, { now = () => new Date() } = {}) {
  let result
  try {
    result = await probe()
  } catch (error) {
    return probeFailureStatus(error, now)
  }
  return buildSupportStatus(result, { now })
}

/** BaseContainer fields that do not gate the current plugin effect. */
export const OPTIONAL_BASE_CONTAINER_FIELDS = Object.freeze(
  BASE_CONTAINER_FIELDS.filter(field => !REQUIRED_FIELDS.includes(field)),
)
