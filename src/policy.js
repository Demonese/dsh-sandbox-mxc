/**
 * Provider-side DSH policy mapping.
 *
 * The approved model is ambient read (local drive roots plus the workspace),
 * read-only confinement without workspace writes, and workspace-write with the
 * workspace plus DSH's `additionalWritableRoots` honored at the process level.
 * The runner receives the computed mapping and rechecks it independently.
 */
import {
  SandboxInvalidRootError,
  canonicalPath,
  workspaceWritableRoots,
} from '@deepseek-ai/dsh-sandbox'
import {
  addUncoveredReadRoot,
  dedupeWindowsPaths,
  enumerateExistingDriveRoots,
  isAbsoluteWindowsPath,
  isExistingWindowsDirectory,
  isUncWindowsPath,
  isWindowsVolumeRoot,
  windowsPathKey,
} from './paths.js'
import { POLICY_VERSION } from './runner-policy.js'

const SUPPORTED_MODES = new Set(['read-only', 'workspace-write'])

/**
 * Validate a DSH policy and compute the runner policy payload.
 *
 * @param {import('@deepseek-ai/dsh-sandbox').SandboxPolicy} policy - DSH per-call policy.
 * @returns {{ version: number, mode: 'read-only' | 'workspace-write', workspaceRoot: string, readwritePaths: string[], readonlyPaths: string[] }} runner policy payload.
 * @throws {SandboxInvalidRootError} when the workspace or an extra writable
 *   root cannot be enforced by BaseContainer.
 * @throws {TypeError} when the mode is outside the confined modes.
 */
export function buildRunnerPolicy(policy) {
  if (policy === null || typeof policy !== 'object' || !SUPPORTED_MODES.has(policy.mode)) {
    throw new TypeError('MXC provider only maps read-only and workspace-write policies')
  }
  if (!isAbsoluteWindowsPath(policy.workspaceRoot)) {
    throw new SandboxInvalidRootError(
      String(policy.workspaceRoot),
      'expected an absolute Windows directory path',
      'workspace root',
    )
  }
  if (isUncWindowsPath(policy.workspaceRoot)) {
    throw new SandboxInvalidRootError(
      String(policy.workspaceRoot),
      'UNC and network paths are not supported; use a local drive path',
      'workspace root',
    )
  }

  const ambientReadRoots = enumerateExistingDriveRoots()

  if (policy.mode === 'read-only') {
    const workspaceRoot = canonicalPath(policy.workspaceRoot)
    if (isUncWindowsPath(workspaceRoot)) {
      throw new SandboxInvalidRootError(
        String(policy.workspaceRoot),
        'workspace resolves to a UNC or network path, which is not supported',
        'workspace root',
      )
    }
    let readonlyPaths = ambientReadRoots
    if (isAbsoluteWindowsPath(workspaceRoot) && isExistingWindowsDirectory(workspaceRoot)) {
      readonlyPaths = addUncoveredReadRoot(readonlyPaths, workspaceRoot)
    }
    return {
      version: POLICY_VERSION,
      mode: 'read-only',
      workspaceRoot,
      readwritePaths: [],
      readonlyPaths: dedupeWindowsPaths(readonlyPaths),
    }
  }

  // DSH validates additional roots (existence, directory, symlink rejection)
  // and canonicalizes the workspace; propagate its SandboxInvalidRootError.
  if (Array.isArray(policy.additionalWritableRoots)) {
    for (const root of policy.additionalWritableRoots) {
      if (isUncWindowsPath(root)) {
        throw new SandboxInvalidRootError(
          String(root),
          'UNC and network paths are not supported; use a local drive path',
          'additional writable directory',
        )
      }
    }
  }
  const writableRoots = workspaceWritableRoots(policy)
  const workspaceRoot = writableRoots[0]
  if (!isExistingWindowsDirectory(workspaceRoot)) {
    throw new SandboxInvalidRootError(
      policy.workspaceRoot,
      'expected an existing directory',
      'workspace root',
    )
  }
  const workspaceKey = windowsPathKey(workspaceRoot)
  for (const root of writableRoots) {
    if (isUncWindowsPath(root)) {
      throw new SandboxInvalidRootError(
        root,
        'UNC and network paths are not supported; use a local drive path',
        windowsPathKey(root) === workspaceKey ? 'workspace root' : 'additional writable directory',
      )
    }
    if (isWindowsVolumeRoot(root)) {
      throw new SandboxInvalidRootError(
        root,
        'MXC BaseContainer cannot grant write access to a volume root; choose a directory below a volume root',
        windowsPathKey(root) === workspaceKey ? 'workspace root' : 'additional writable directory',
      )
    }
  }

  return {
    version: POLICY_VERSION,
    mode: 'workspace-write',
    workspaceRoot,
    readwritePaths: dedupeWindowsPaths(writableRoots),
    readonlyPaths: dedupeWindowsPaths(ambientReadRoots),
  }
}
