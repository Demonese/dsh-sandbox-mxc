/**
 * Host and fallback LOCALAPPDATA resolution for confined workloads.
 *
 * DSH's PTC runtime deliberately starts `code run` workers with a minimal OS
 * environment (PATH, PATHEXT, SYSTEMROOT, WINDIR, TEMP, TMP) and clears the
 * rest, including LOCALAPPDATA. The MXC runner still needs a base LocalAppData
 * directory before PSEC can create a per-run container profile. The provider
 * reads the Host value at each confine() call and carries it in the runner
 * policy; the runner falls back to the user's known AppData location when a
 * caller does not provide one. TEMP/TMP are deliberately not consulted because
 * they can point anywhere and are not a LocalAppData base.
 */
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { win32 as windowsPath } from 'node:path'
import {
  isAbsoluteWindowsPath,
  isUncWindowsPath,
  isWindowsVolumeRoot,
} from './paths.js'

/**
 * Read one environment variable case-insensitively from a plain map.
 *
 * @param {unknown} environment - environment map.
 * @param {string} name - variable name.
 * @returns {string | undefined} string value, if present.
 */
function environmentValue(environment, name) {
  if (environment === null || typeof environment !== 'object' || Array.isArray(environment)) {
    return undefined
  }
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(environment)) {
    if (key.toLowerCase() !== wanted) continue
    return typeof value === 'string' ? value : undefined
  }
  return undefined
}

/**
 * Whether a value can serve as the base LocalAppData directory.
 *
 * The path must be an existing local drive directory below a volume root:
 * MXC/PSEC creates `Packages\sandbox.{GUID}\AC` beneath it, and UNC, device,
 * and volume-root locations are outside the approved sandbox model.
 *
 * @param {unknown} value - candidate path.
 * @returns {boolean} true when the value is a usable local directory.
 */
export function isUsableLocalAppDataDirectory(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return false
  if (!isAbsoluteWindowsPath(value) || isUncWindowsPath(value) || isWindowsVolumeRoot(value)) {
    return false
  }
  try {
    return statSync(value).isDirectory()
  } catch {
    return false
  }
}

/**
 * Read the Host's LOCALAPPDATA for one confine() call.
 *
 * Missing, malformed, or non-directory values are ignored rather than
 * forwarded: the runner still has its known-folder fallback and reports the
 * established missing-variable failure if it is not usable either.
 *
 * @param {Record<string, string | undefined>} [environment] - Host environment.
 * @returns {string | undefined} usable Host LOCALAPPDATA.
 */
export function readHostLocalAppData(environment = process.env) {
  const value = environmentValue(environment, 'LOCALAPPDATA')
  return isUsableLocalAppDataDirectory(value) ? value : undefined
}

/**
 * Attach the current Host LOCALAPPDATA to a runner policy payload.
 *
 * The field is omitted when the Host value is unusable, so the runner applies
 * its known-directory fallback or the established missing-variable failure.
 *
 * @param {Record<string, unknown>} payload - provider-built runner policy payload.
 * @param {Record<string, string | undefined>} [environment] - Host environment.
 * @returns {Record<string, unknown>} payload with an optional Host hint.
 */
export function withHostLocalAppData(payload, environment = process.env) {
  const hostLocalAppData = readHostLocalAppData(environment)
  return hostLocalAppData === undefined ? payload : { ...payload, hostLocalAppData }
}

/**
 * Derive a base LocalAppData for a launch whose caller environment omits it.
 *
 * Only the user's Windows known profile directory is consulted. TEMP and TMP
 * are intentionally ignored: they may point anywhere and are not a
 * LocalAppData base.
 *
 * @param {object} [options] - resolution options.
 * @param {string} [options.homeDirectory] - test hook overriding os.homedir().
 * @returns {string | undefined} usable LocalAppData directory.
 */
export function deriveLocalAppData(options = {}) {
  let home = options.homeDirectory
  if (home === undefined) {
    try {
      home = homedir()
    } catch {
      home = undefined
    }
  }
  if (typeof home !== 'string' || home.length === 0) return undefined
  const candidate = windowsPath.join(home, 'AppData', 'Local')
  return isUsableLocalAppDataDirectory(candidate) ? candidate : undefined
}
