/**
 * Normal-mode in-container wrapper for a configured session temp directory.
 *
 * PSEC rewrites TEMP/TMP for the first process in a container. The wrapper is
 * that first process and points its child (the actual workload) at the
 * persistent per-session directory, then passes stdin/stdout/stderr and the
 * exit code through unchanged.
 */
import { fileURLToPath } from 'node:url'

/** Path to the in-container normal-mode wrapper. */
export const EXEC_BRIDGE_PATH = fileURLToPath(new URL('./exec-bridge.js', import.meta.url))

/**
 * Build the MXC command argv for a normal-mode launch with a session temp.
 *
 * @param {readonly string[]} argv - validated caller argv.
 * @param {{nodeExecutable?: string, bridgePath?: string}} [options]
 * @returns {string[]} wrapper argv with the caller argv unchanged after `--`.
 */
export function buildExecBridgeArgv(argv, {
  nodeExecutable = process.execPath,
  bridgePath = EXEC_BRIDGE_PATH,
} = {}) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new Error('exec bridge requires a caller argv')
  }
  if (typeof nodeExecutable !== 'string' || nodeExecutable.length === 0 || nodeExecutable.includes('\0')) {
    throw new Error('exec bridge requires a valid Node executable path')
  }
  if (typeof bridgePath !== 'string' || bridgePath.length === 0 || bridgePath.includes('\0')) {
    throw new Error('exec bridge requires a valid bridge script path')
  }
  return [nodeExecutable, bridgePath, '--', ...argv]
}
