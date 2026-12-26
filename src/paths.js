/**
 * Windows path helpers shared by the provider and runner.
 *
 * These functions use the explicit `win32` path implementation so comparisons
 * are deterministic (case-insensitive, backslash-normalized) and remain unit
 * testable. They intentionally do not import DSH packages: the runner is a
 * standalone Node process and must not depend on host peer resolution.
 */
import { realpathSync, statSync } from 'node:fs'
import { win32 as windowsPath } from 'node:path'

/**
 * Whether a normalized path uses a Win32 device namespace that cannot be a
 * bounded directory root: DOS devices (`\\.\...`), the NT `GLOBALROOT` or
 * `PIPE` namespaces, and unknown `\\?\` forms. Extended-length filesystem
 * paths (`\\?\C:\...`, `\\?\UNC\server\share\...`, and
 * `\\?\Volume{...}\`) remain valid.
 *
 * @param {string} normalized - normalized absolute Windows path.
 * @returns {boolean} true for a device or unsupported extended namespace.
 */
function isDeviceNamespacePath(normalized) {
  if (normalized.startsWith('\\\\.\\')) return true
  if (!normalized.startsWith('\\\\?\\')) return false
  const rest = normalized.slice(4)
  if (/^[A-Za-z]:\\/u.test(rest)) return false
  if (/^UNC\\[^\\]+\\[^\\]+(?:\\|$)/iu.test(rest)) return false
  if (/^Volume\{[0-9a-f-]+\}(?:\\|$)/iu.test(rest)) return false
  return true
}

/**
 * Whether a value is an absolute Windows path free of NUL bytes and outside
 * device or unsupported extended namespaces.
 *
 * @param {unknown} value - candidate path.
 * @returns {boolean} true for an absolute Windows filesystem path.
 */
export function isAbsoluteWindowsPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || !windowsPath.isAbsolute(value)) {
    return false
  }
  if (isDeviceNamespacePath(windowsPath.normalize(value))) return false
  // `path.win32.isAbsolute('\\foo')` is true, but a drive-relative rooted path
  // is not fully qualified and MXC requires fully qualified paths.
  const root = windowsPath.parse(windowsPath.normalize(value)).root
  return /^[A-Za-z]:\\$/u.test(root) || root.startsWith('\\\\')
}

/**
 * Whether an absolute Windows path uses a UNC or network-share spelling.
 *
 * Local drive roots (`C:\...`), extended local drives (`\\?\C:\...`), and
 * volume GUID paths (`\\?\Volume{...}\`) are not UNC. Both ordinary
 * (`\\server\share\...`) and extended (`\\?\UNC\server\share\...`) forms are.
 * UNC paths are rejected by policy: the approved read model covers local drive
 * roots and the workspace only, and MXC's UNC behaviour (a CMD warning and an
 * unrecognised write-denial error) is not a bounded, classified guarantee.
 *
 * @param {unknown} value - candidate path.
 * @returns {boolean} true for an absolute UNC/network path.
 */
export function isUncWindowsPath(value) {
  if (!isAbsoluteWindowsPath(value)) return false
  const normalized = windowsPath.normalize(value)
  if (/^\\\\\?\\UNC\\/iu.test(normalized)) return true
  return normalized.startsWith('\\\\') && !normalized.startsWith('\\\\?\\')
}

/**
 * Normalize a path and remove trailing separators except at the volume root.
 *
 * @param {string} value - absolute Windows path.
 * @returns {string} normalized path.
 */
function trimTrailingSeparators(value) {
  const normalized = windowsPath.normalize(value)
  const root = windowsPath.parse(normalized).root
  let length = normalized.length
  while (length > root.length && (normalized[length - 1] === '\\' || normalized[length - 1] === '/')) {
    length -= 1
  }
  return normalized.slice(0, length)
}

/**
 * Comparison key for a Windows path: normalized and case-folded.
 *
 * @param {string} value - absolute Windows path.
 * @returns {string} comparison key.
 */
export function windowsPathKey(value) {
  return trimTrailingSeparators(value).toLowerCase()
}

/**
 * Whether an absolute path names a volume root (`C:\`, `\\server\share\`).
 *
 * MXC's BaseContainer read-only grants cascade from a volume root, while
 * read-write grants do not. A write root at a volume root therefore cannot
 * express DSH's bounded workspace grant and must be rejected.
 *
 * @param {unknown} value - candidate path.
 * @returns {boolean} true when it is an absolute volume root.
 */
export function isWindowsVolumeRoot(value) {
  if (!isAbsoluteWindowsPath(value)) return false
  const normalized = windowsPath.normalize(value)
  // `path.win32.parse` does not treat an extended UNC share (`\\?\UNC\...`)
  // as a root, so compare its ordinary UNC spelling instead. The extended
  // prefix is case-insensitive on Windows (`\\?\unc\...` too).
  const comparable = /^\\\\\?\\UNC\\/iu.test(normalized)
    ? windowsPath.normalize(`\\\\${normalized.slice(8)}`)
    : normalized
  const root = windowsPath.parse(comparable).root
  return root.length > 0 && windowsPathKey(comparable) === windowsPathKey(root)
}

/**
 * Whether `target` is the same path as `root` or lies below it.
 *
 * @param {string} root - absolute root directory.
 * @param {string} target - absolute candidate path.
 * @returns {boolean} true when contained.
 */
export function isWindowsPathCovered(root, target) {
  if (!isAbsoluteWindowsPath(root) || !isAbsoluteWindowsPath(target)) return false
  const relative = windowsPath.relative(windowsPathKey(root), windowsPathKey(target))
  return relative === ''
    || (relative !== '..' && !relative.startsWith(`..${windowsPath.sep}`) && !windowsPath.isAbsolute(relative))
}

/**
 * Deduplicate absolute Windows paths case-insensitively, preserving spelling
 * and order of the first occurrence.
 *
 * @param {readonly string[]} paths - absolute Windows paths.
 * @returns {string[]} deduplicated copy.
 * @throws {TypeError} when an entry is not an absolute Windows path.
 */
export function dedupeWindowsPaths(paths) {
  const seen = new Set()
  const result = []
  for (const path of paths) {
    if (!isAbsoluteWindowsPath(path)) {
      throw new TypeError(`expected an absolute Windows path, got ${JSON.stringify(path)}`)
    }
    const key = windowsPathKey(path)
    if (!seen.has(key)) {
      seen.add(key)
      result.push(path)
    }
  }
  return result
}

/**
 * Append a read root only when no existing root already covers it.
 *
 * @param {readonly string[]} roots - existing read roots.
 * @param {string} candidate - absolute read root to add.
 * @returns {string[]} new array, or a copy when already covered.
 */
export function addUncoveredReadRoot(roots, candidate) {
  if (!isAbsoluteWindowsPath(candidate)) {
    throw new TypeError(`expected an absolute Windows read root, got ${JSON.stringify(candidate)}`)
  }
  return roots.some(root => isWindowsPathCovered(root, candidate)) ? [...roots] : [...roots, candidate]
}

/**
 * Whether an absolute path currently resolves to a directory.
 *
 * @param {unknown} value - candidate path.
 * @returns {boolean} true for an existing directory.
 */
export function isExistingWindowsDirectory(value) {
  if (!isAbsoluteWindowsPath(value)) return false
  try {
    return statSync(value).isDirectory()
  } catch {
    return false
  }
}

/**
 * Resolve an existing directory to its physical path.
 *
 * @param {string} value - absolute Windows directory path.
 * @returns {string} physical directory path.
 * @throws {Error} when the path is not absolute, cannot be resolved, or is not
 *   a directory.
 */
export function canonicalizeExistingDirectory(value) {
  if (!isAbsoluteWindowsPath(value)) {
    throw new Error(
      `expected an absolute Windows directory path (device namespaces are not supported), got ${JSON.stringify(value)}`,
    )
  }
  let physical
  try {
    physical = realpathSync.native(value)
  } catch (error) {
    throw new Error(`cannot resolve directory ${JSON.stringify(value)}: ${error?.message ?? String(error)}`)
  }
  let directory = false
  try {
    directory = statSync(physical).isDirectory()
  } catch (error) {
    throw new Error(`cannot inspect resolved directory ${JSON.stringify(value)}: ${error?.message ?? String(error)}`)
  }
  if (!directory) {
    throw new Error(`path is not a directory: ${JSON.stringify(value)}`)
  }
  return physical
}

/**
 * Enumerate existing drive-letter roots (`C:\`, `D:\`, ...).
 *
 * These are the ambient readable roots for the approved read-anywhere read
 * model. Only drive roots that currently stat as directories are returned;
 * removable drives with no media and disconnected mappings are skipped.
 * Connected mapped network drives are included because they appear as drive
 * letters.
 *
 * @returns {string[]} canonical drive-root spellings.
 */
export function enumerateExistingDriveRoots() {
  const roots = []
  for (let code = 65; code <= 90; code += 1) {
    const root = `${String.fromCharCode(code)}:\\`
    try {
      if (statSync(root).isDirectory()) roots.push(root)
    } catch {
      // Missing drives and empty removable drives are not readable roots.
    }
  }
  return roots
}
