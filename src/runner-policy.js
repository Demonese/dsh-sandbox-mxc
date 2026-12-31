/**
 * Runner policy payload schema and codec.
 *
 * The provider computes the concrete filesystem mapping from the DSH policy and
 * passes it to the runner as one base64url-encoded JSON argument. The runner
 * validates the payload structurally before launching anything; the mappings
 * are intentionally not reconstructed from a raw DSH policy in the runner
 * because the runner cannot rely on DSH host peer resolution.
 */
import {
  dedupeWindowsPaths,
  isAbsoluteWindowsPath,
  isUncWindowsPath,
  isWindowsVolumeRoot,
  windowsPathKey,
} from './paths.js'

/** Flag introducing the encoded policy payload in runner argv. */
export const POLICY_FLAG = '--policy'

/** Payload schema version. */
export const POLICY_VERSION = 1

/** Maximum decoded JSON policy size accepted from the provider. */
export const MAX_POLICY_JSON_BYTES = 16384

/** Base64url expansion of {@link MAX_POLICY_JSON_BYTES}, plus padding headroom. */
export const MAX_POLICY_ENCODED_CHARS = Math.ceil(MAX_POLICY_JSON_BYTES / 3) * 4 + 4

const SUPPORTED_MODES = new Set(['read-only', 'workspace-write'])
const BASE64URL = /^[A-Za-z0-9_-]+$/u

/**
 * Validate and detach a runner policy payload.
 *
 * @param {unknown} payload - parsed JSON policy payload.
 * @returns {{ version: number, mode: 'read-only' | 'workspace-write', workspaceRoot: string, readwritePaths: string[], readonlyPaths: string[], hostLocalAppData?: string, sessionTempDir?: string }} normalized copy.
 * @throws {Error} when the payload shape or mapping is invalid.
 */
export function validateRunnerPolicy(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('runner policy payload must be an object')
  }
  if (payload.version !== POLICY_VERSION) {
    throw new Error(`unsupported runner policy version: ${JSON.stringify(payload.version)}`)
  }
  if (!SUPPORTED_MODES.has(payload.mode)) {
    throw new Error(`unsupported runner policy mode: ${JSON.stringify(payload.mode)}`)
  }
  if (!isAbsoluteWindowsPath(payload.workspaceRoot)) {
    throw new Error(
      'runner policy workspaceRoot must be an absolute Windows path without NUL bytes or device namespaces',
    )
  }
  if (isUncWindowsPath(payload.workspaceRoot)) {
    throw new Error('runner policy workspaceRoot must be a local drive path; UNC and network paths are not supported')
  }
  if (payload.hostLocalAppData !== undefined) {
    if (!isAbsoluteWindowsPath(payload.hostLocalAppData)) {
      throw new Error(
        'runner policy hostLocalAppData must be an absolute Windows path without NUL bytes or device namespaces',
      )
    }
    if (isUncWindowsPath(payload.hostLocalAppData)) {
      throw new Error(
        'runner policy hostLocalAppData must be a local drive path; UNC and network paths are not supported',
      )
    }
    if (isWindowsVolumeRoot(payload.hostLocalAppData)) {
      throw new Error('runner policy hostLocalAppData must be a directory below a volume root')
    }
  }
  if (payload.sessionTempDir !== undefined) {
    if (!isAbsoluteWindowsPath(payload.sessionTempDir)) {
      throw new Error(
        'runner policy sessionTempDir must be an absolute Windows path without NUL bytes or device namespaces',
      )
    }
    if (isUncWindowsPath(payload.sessionTempDir)) {
      throw new Error(
        'runner policy sessionTempDir must be a local drive path; UNC and network paths are not supported',
      )
    }
    if (isWindowsVolumeRoot(payload.sessionTempDir)) {
      throw new Error('runner policy sessionTempDir must be a directory below a volume root')
    }
  }

  const readwritePaths = validatePathArray('readwritePaths', payload.readwritePaths)
  const readonlyPaths = validatePathArray('readonlyPaths', payload.readonlyPaths)

  for (const path of readwritePaths) {
    if (isWindowsVolumeRoot(path)) {
      throw new Error(`runner policy refuses volume-root readwrite path ${JSON.stringify(path)}`)
    }
  }

  if (payload.mode === 'read-only') {
    if (readwritePaths.length !== 0) {
      throw new Error('read-only runner policy must not carry readwritePaths')
    }
  } else {
    if (readwritePaths.length === 0) {
      throw new Error('workspace-write runner policy requires at least one readwrite path')
    }
    const workspaceKey = windowsPathKey(payload.workspaceRoot)
    if (!readwritePaths.some(path => windowsPathKey(path) === workspaceKey)) {
      throw new Error('workspace-write runner policy must grant readwrite access to workspaceRoot')
    }
  }

  const normalized = {
    version: POLICY_VERSION,
    mode: payload.mode,
    workspaceRoot: payload.workspaceRoot,
    readwritePaths: dedupeWindowsPaths(readwritePaths),
    readonlyPaths: dedupeWindowsPaths(readonlyPaths),
  }
  if (payload.hostLocalAppData !== undefined) {
    normalized.hostLocalAppData = payload.hostLocalAppData
  }
  if (payload.sessionTempDir !== undefined) {
    normalized.sessionTempDir = payload.sessionTempDir
  }
  return normalized
}

/**
 * Validate one path array from the payload.
 *
 * @param {string} name - field name for diagnostics.
 * @param {unknown} value - candidate array.
 * @returns {string[]} validated paths.
 */
function validatePathArray(name, value) {
  if (!Array.isArray(value)) {
    throw new Error(`runner policy ${name} must be an array`)
  }
  const paths = []
  for (let index = 0; index < value.length; index += 1) {
    const path = value[index]
    if (!isAbsoluteWindowsPath(path)) {
      throw new Error(
        `runner policy ${name}[${index}] must be an absolute Windows path without NUL bytes or device namespaces`,
      )
    }
    if (isUncWindowsPath(path)) {
      throw new Error(
        `runner policy ${name}[${index}] must be a local drive path; UNC and network paths are not supported`,
      )
    }
    paths.push(path)
  }
  return paths
}

/**
 * Validate and encode a policy payload for the runner argument.
 *
 * @param {unknown} payload - policy payload.
 * @returns {string} base64url-encoded JSON.
 * @throws {Error} when the payload is invalid or too large.
 */
export function encodeRunnerPolicy(payload) {
  const normalized = validateRunnerPolicy(payload)
  const json = JSON.stringify(normalized)
  const bytes = Buffer.byteLength(json, 'utf8')
  if (bytes > MAX_POLICY_JSON_BYTES) {
    throw new Error(`runner policy payload is ${bytes} bytes; maximum is ${MAX_POLICY_JSON_BYTES}`)
  }
  return Buffer.from(json, 'utf8').toString('base64url')
}

/**
 * Decode and validate the runner argument.
 *
 * @param {unknown} encoded - base64url policy argument.
 * @returns {ReturnType<typeof validateRunnerPolicy>} validated payload.
 * @throws {Error} when decoding or validation fails.
 */
export function decodeRunnerPolicy(encoded) {
  if (typeof encoded !== 'string' || encoded.length === 0) {
    throw new Error('runner policy payload is empty or not a string')
  }
  if (encoded.length > MAX_POLICY_ENCODED_CHARS) {
    throw new Error(`runner policy payload is too long (${encoded.length} characters)`)
  }
  if (!BASE64URL.test(encoded)) {
    throw new Error('runner policy payload is not unpadded base64url')
  }
  let json
  try {
    json = Buffer.from(encoded, 'base64url').toString('utf8')
  } catch (error) {
    throw new Error(`cannot decode runner policy payload: ${error?.message ?? String(error)}`)
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_POLICY_JSON_BYTES) {
    throw new Error(`runner policy JSON exceeds ${MAX_POLICY_JSON_BYTES} bytes`)
  }
  let payload
  try {
    payload = JSON.parse(json)
  } catch (error) {
    throw new Error(`runner policy payload is not valid JSON: ${error?.message ?? String(error)}`)
  }
  return validateRunnerPolicy(payload)
}
