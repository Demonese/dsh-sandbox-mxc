/**
 * Per-session persistent temporary directories.
 *
 * MXC's PSEC rewriting of TEMP/TMP/LOCALAPPDATA is tied to each container
 * process, so the provider cannot keep the default container temp across
 * invocations. This module instead creates a host directory keyed by the DSH
 * session id, receives it as an explicitly granted read-write root, and lets
 * the in-container wrappers point descendant processes (the workload and its
 * children) at that directory.
 *
 * The directory is intentionally never cleaned up here: retaining its data is
 * the feature. Callers can remove the configured root when they no longer need
 * the data. Agentless calls have no session id and keep the default ephemeral
 * container temp.
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { win32 as windowsPath } from 'node:path'
import {
  canonicalizeExistingDirectory,
  isAbsoluteWindowsPath,
  isUncWindowsPath,
  isWindowsPathCovered,
  isWindowsVolumeRoot,
  windowsPathKey,
} from './paths.js'

/** Environment variable that carries the persistent directory to the in-container wrapper. */
export const SESSION_TEMP_ENV = 'DSH_MXC_SESSION_TEMP'

/** Length of the hex session key used as the directory name (128 bits). */
export const SESSION_TEMP_KEY_LENGTH = 32

/** Environment names that the wrappers point at the persistent directory. */
const TEMP_NAMES = Object.freeze(['TEMP', 'TMP', 'TMPDIR'])

/**
 * Validate and normalize the configured session temp root.
 *
 * An empty value disables the feature. A non-empty value must be an absolute
 * local Windows directory below a volume root; it does not need to exist yet.
 *
 * @param {unknown} value - configured `sessionTempRoot`.
 * @returns {string | undefined} normalized absolute path, or undefined when disabled.
 * @throws {TypeError} when the configured path cannot be used as a private root.
 */
export function resolveSessionTempRoot(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new TypeError('sessionTempRoot must be a string')
  const candidate = value.trim()
  if (candidate.length === 0) return undefined
  if (!isAbsoluteWindowsPath(candidate)) {
    throw new TypeError('sessionTempRoot must be an absolute local Windows directory path')
  }
  if (isUncWindowsPath(candidate)) {
    throw new TypeError('sessionTempRoot must be a local drive path; UNC and network paths are not supported')
  }
  if (isWindowsVolumeRoot(candidate)) {
    throw new TypeError('sessionTempRoot must be a directory below a volume root, not the volume root itself')
  }
  const normalized = windowsPath.normalize(candidate)
  const root = windowsPath.parse(normalized).root
  let trimmed = normalized
  while (trimmed.length > root.length && (trimmed.endsWith('\\') || trimmed.endsWith('/'))) {
    trimmed = trimmed.slice(0, -1)
  }
  return trimmed
}

/**
 * Derive the stable directory name for one DSH session id.
 *
 * Session ids are opaque strings and are never used as path components
 * directly. Truncating SHA-256 to 128 bits keeps the path short while making
 * accidental collisions negligible.
 *
 * @param {unknown} sessionId - DSH session id.
 * @returns {string} lowercase hexadecimal key.
 * @throws {TypeError} when the session id is not a non-empty string.
 */
export function sessionTempKey(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new TypeError('sessionId must be a non-empty string to derive a session temp directory')
  }
  return createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, SESSION_TEMP_KEY_LENGTH)
}

/**
 * Compute the expected persistent temp directory for a session.
 *
 * @param {string} root - normalized configured session temp root.
 * @param {string} sessionId - DSH session id.
 * @returns {string} `<root>\<session-key>\tmp`.
 */
export function sessionTempPath(root, sessionId) {
  return windowsPath.join(root, sessionTempKey(sessionId), 'tmp')
}

/**
 * Create (if necessary) and validate one session's persistent temp directory.
 *
 * The configured root may be a junction or symlink; its physical location is
 * used. A per-session directory that resolves anywhere else is refused so a
 * pre-created or swapped junction cannot redirect later runs.
 *
 * @param {string} root - configured session temp root.
 * @param {string} sessionId - DSH session id.
 * @returns {string} physical path of the session temp directory.
 * @throws {Error} when the root or session directory cannot be created or is redirected.
 */
export function ensureSessionTempDirectory(root, sessionId) {
  const normalizedRoot = resolveSessionTempRoot(root)
  if (normalizedRoot === undefined) {
    throw new TypeError('sessionTempRoot must be configured to prepare a session temp directory')
  }
  const key = sessionTempKey(sessionId)
  try {
    mkdirSync(normalizedRoot, { recursive: true })
  } catch (error) {
    throw new Error(
      `cannot create session temp root ${JSON.stringify(normalizedRoot)}: ${error?.message ?? String(error)}`,
      { cause: error },
    )
  }
  const physicalRoot = canonicalizeExistingDirectory(normalizedRoot)
  const expected = windowsPath.join(physicalRoot, key, 'tmp')
  try {
    mkdirSync(expected, { recursive: true })
  } catch (error) {
    throw new Error(
      `cannot create session temp directory ${JSON.stringify(expected)}: ${error?.message ?? String(error)}`,
      { cause: error },
    )
  }
  const physical = canonicalizeExistingDirectory(expected)
  if (windowsPathKey(physical) !== windowsPathKey(expected)) {
    throw new Error(
      `session temp directory ${JSON.stringify(expected)} resolves to ${JSON.stringify(physical)}; refusing a redirected path`,
    )
  }
  return physical
}

/**
 * Refuse a session temp directory that overlaps the session workspace.
 *
 * A temp directory inside the workspace would make read-only mode writable
 * beneath the workspace; a temp directory containing the workspace would grant
 * write access to the whole workspace. Both are configuration errors.
 *
 * @param {string} tempDir - session temp directory.
 * @param {string} workspaceRoot - workspace root for the current call.
 * @returns {void}
 * @throws {Error} when the two directories overlap.
 */
export function assertSessionTempOutsideWorkspace(tempDir, workspaceRoot) {
  if (!isAbsoluteWindowsPath(tempDir) || !isAbsoluteWindowsPath(workspaceRoot)) {
    throw new TypeError('session temp directory and workspace must be absolute Windows paths')
  }
  if (isWindowsPathCovered(tempDir, workspaceRoot) || isWindowsPathCovered(workspaceRoot, tempDir)) {
    throw new Error(
      `session temp directory ${JSON.stringify(tempDir)} must not overlap the workspace ${JSON.stringify(workspaceRoot)}`,
    )
  }
}

/**
 * Return a copy of `environment` whose temp variables point at `tempDir`.
 *
 * Used inside the container after PSEC has created the first process: children
 * inherit the environment they are given, so overriding these names here makes
 * the workload and its descendants use the persistent directory.
 *
 * @param {Record<string, string | undefined>} environment - base environment.
 * @param {string} tempDir - persistent temp directory.
 * @returns {Record<string, string>} new environment with TEMP, TMP and TMPDIR replaced.
 */
export function withSessionTempEnvironment(environment, tempDir) {
  if (environment === null || typeof environment !== 'object' || Array.isArray(environment)) {
    throw new TypeError('environment must be an object')
  }
  if (typeof tempDir !== 'string' || tempDir.length === 0 || tempDir.includes('\0')) {
    throw new TypeError('session temp directory must be a non-empty path without NUL bytes')
  }
  const result = {}
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) continue
    if (TEMP_NAMES.includes(key.toUpperCase())) continue
    result[key] = value
  }
  result.TEMP = tempDir
  result.TMP = tempDir
  result.TMPDIR = tempDir
  return result
}

/**
 * Set one environment variable in a mutable plain map, replacing a different
 * casing of the same Windows name if present.
 *
 * @param {Record<string, string>} environment - environment map to mutate.
 * @param {string} name - variable name.
 * @param {string} value - variable value.
 * @returns {void}
 */
export function setEnvironmentVariable(environment, name, value) {
  const wanted = name.toLowerCase()
  for (const key of Object.keys(environment)) {
    if (key.toLowerCase() === wanted) delete environment[key]
  }
  environment[name] = value
}
