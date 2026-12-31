/**
 * Build the concrete MXC ContainerRequest from a validated runner policy.
 *
 * This module is runner-side and depends only on Node built-ins and local
 * modules. It revalidates filesystem metadata at launch time (directory
 * existence, physical-path identity, no volume-root write grants), adds the
 * runner's cwd as a read root when the policy does not already cover it, and
 * applies the user-approved fixed UI and allow-all network settings.
 */
import {
  canonicalizeExistingDirectory,
  isExistingWindowsDirectory,
  isUncWindowsPath,
  isWindowsPathCovered,
  isWindowsVolumeRoot,
  windowsPathKey,
} from './paths.js'
import { buildExecBridgeArgv } from './exec-launcher.js'
import { deriveLocalAppData } from './local-app-data.js'
import { validateRunnerPolicy } from './runner-policy.js'
import { buildControlBridgeArgv } from './subprocess-control.js'
import {
  SESSION_TEMP_ENV,
  assertSessionTempOutsideWorkspace,
  setEnvironmentVariable,
} from './session-temp.js'
import { toWindowsCommandLine } from './win32-command.js'

/**
 * Environment variables MXC requires for a Windows ProcessContainer launch.
 * LOCALAPPDATA may be supplied by the runner when the caller's environment was
 * scrubbed (PTC code run): the provider's Host value or a known-profile fallback.
 */
export const REQUIRED_ENVIRONMENT_NAMES = Object.freeze(['SYSTEMROOT', 'LOCALAPPDATA'])

/**
 * Approved network mapping: egress, ingress, and host loopback are all allowed.
 * DSH has no network dimension; denying by default would break package managers,
 * git, and local service workflows.
 */
export const FIXED_NETWORK_POLICY = Object.freeze({
  egress: Object.freeze({ default: 'allow' }),
  ingress: Object.freeze({ default: 'allow', hostLoopback: 'allow' }),
})

/**
 * UI stays enabled so Win32k-dependent programs (node.exe, pwsh.exe) can
 * initialize; clipboard and input injection remain at their denied defaults.
 */
export const FIXED_UI_POLICY = Object.freeze({ disable: false })

/**
 * Build the MXC request for one workload invocation.
 *
 * @param {object} input - invocation inputs.
 * @param {unknown} input.policy - runner policy payload (validated here).
 * @param {readonly string[]} input.argv - exact caller argv.
 * @param {string} input.cwd - runner's current working directory.
 * @param {Record<string, string | undefined>} input.environment - runner environment to forward.
 * @param {boolean} [input.controlBridge] - wrap argv for the DSH control-channel bridge.
 * @returns {Record<string, unknown>} complete MXC ContainerRequest.
 * @throws {Error} when policy, paths, environment, or argv cannot be enforced.
 */
export function buildWorkloadRequest({ policy, argv, cwd, environment, controlBridge = false }) {
  const normalized = validateRunnerPolicy(policy)

  if (isUncWindowsPath(cwd)) {
    throw new Error('UNC and network working directories are not supported')
  }
  const physicalCwd = canonicalizeExistingDirectory(cwd)
  if (isUncWindowsPath(physicalCwd)) {
    throw new Error('working directory resolves to a UNC or network path, which is not supported')
  }

  const readwritePaths = []
  for (const path of normalized.readwritePaths) {
    if (isWindowsVolumeRoot(path)) {
      throw new Error(`refusing volume-root readwrite path ${JSON.stringify(path)}`)
    }
    const physical = canonicalizeExistingDirectory(path)
    if (windowsPathKey(physical) !== windowsPathKey(path)) {
      throw new Error(
        `readwrite path must be the physical directory path; ${JSON.stringify(path)} resolves to ${JSON.stringify(physical)}`,
      )
    }
    readwritePaths.push(path)
  }

  let sessionTempDir
  if (normalized.sessionTempDir !== undefined) {
    const physical = canonicalizeExistingDirectory(normalized.sessionTempDir)
    if (windowsPathKey(physical) !== windowsPathKey(normalized.sessionTempDir)) {
      throw new Error(
        `session temp directory must be the physical directory path; ${JSON.stringify(normalized.sessionTempDir)} resolves to ${JSON.stringify(physical)}`,
      )
    }
    const workspaceForOverlap = isExistingWindowsDirectory(normalized.workspaceRoot)
      ? canonicalizeExistingDirectory(normalized.workspaceRoot)
      : normalized.workspaceRoot
    assertSessionTempOutsideWorkspace(normalized.sessionTempDir, workspaceForOverlap)
    sessionTempDir = normalized.sessionTempDir
    if (!readwritePaths.some(path => windowsPathKey(path) === windowsPathKey(sessionTempDir))) {
      readwritePaths.push(sessionTempDir)
    }
  }

  // When DSH requests a control channel, MXC launches the in-container bridge;
  // the bridge receives the caller argv unchanged after `--` and spawns the
  // real target with a fresh fd 7. With a configured session temp but no
  // control channel, the normal-mode wrapper points the target at the
  // persistent directory before starting it.
  let commandArgv
  if (controlBridge) commandArgv = buildControlBridgeArgv(argv)
  else if (sessionTempDir !== undefined) commandArgv = buildExecBridgeArgv(argv)
  else commandArgv = argv
  const command = toWindowsCommandLine(commandArgv)

  const readonlyPaths = [...normalized.readonlyPaths]
  if (![...readwritePaths, ...readonlyPaths].some(root => isWindowsPathCovered(root, physicalCwd))) {
    readonlyPaths.push(physicalCwd)
  }

  const childEnvironment = buildChildEnvironment(environment, normalized.hostLocalAppData)
  if (sessionTempDir !== undefined) {
    setEnvironmentVariable(childEnvironment, SESSION_TEMP_ENV, sessionTempDir)
  }

  return {
    containment: { type: 'processcontainer' },
    command,
    workingDirectory: physicalCwd,
    environment: childEnvironment,
    inheritDefaultEnvironment: false,
    ui: { ...FIXED_UI_POLICY },
    network: {
      egress: { ...FIXED_NETWORK_POLICY.egress },
      ingress: { ...FIXED_NETWORK_POLICY.ingress },
    },
    filesystem: {
      readwritePaths,
      readonlyPaths,
    },
  }
}

/**
 * Copy the runner environment into a plain string map and verify the platform
 * variables MXC requires (case-insensitively, since Windows preserves the
 * machine's spelling such as `SystemRoot`).
 *
 * @param {unknown} environment - runner environment.
 * @param {string} [hostLocalAppData] - Host LOCALAPPDATA captured by the provider.
 * @returns {Record<string, string>} child environment.
 * @throws {Error} when the environment is malformed or lacks required names.
 */
function buildChildEnvironment(environment, hostLocalAppData) {
  if (environment === null || typeof environment !== 'object' || Array.isArray(environment)) {
    throw new Error('environment must be an object')
  }
  const childEnvironment = {}
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) continue
    if (typeof value !== 'string') {
      throw new Error(`environment variable ${JSON.stringify(key)} must be a string`)
    }
    if (key.length === 0 || key.includes('\0') || value.includes('\0')) {
      throw new Error(`environment variable ${JSON.stringify(key)} contains an invalid key or NUL byte`)
    }
    childEnvironment[key] = value
  }
  const valuesByKey = new Map(
    Object.entries(childEnvironment).map(([key, value]) => [key.toLowerCase(), value]),
  )
  for (const required of REQUIRED_ENVIRONMENT_NAMES) {
    const value = valuesByKey.get(required.toLowerCase())
    if (value === undefined) {
      if (required === 'LOCALAPPDATA') {
        const fallback = hostLocalAppData ?? deriveLocalAppData()
        if (fallback !== undefined) {
          childEnvironment.LOCALAPPDATA = fallback
          continue
        }
      }
      throw new Error(`environment is missing required MXC variable ${required}`)
    }
    if (value.trim().length === 0) {
      throw new Error(`environment variable ${required} must not be empty`)
    }
  }
  return childEnvironment
}
