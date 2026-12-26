/**
 * DSH subprocess control-channel constants and runner helpers.
 *
 * DSH can ask its subprocess layer for a private byte stream alongside stdin,
 * stdout, and stderr (DSH PTC uses it for its worker RPC). On Windows that
 * stream is a pipe inherited at file descriptor 7, announced by
 * `DSH_SUBPROCESS_CONTROL=pipe`. DSH spawns the runner as its subprocess
 * target with fd 7 inherited, so the runner owns the descriptor. MXC's
 * ProcessContainer exposes only standard input, output, and error to a
 * workload, so an MXC workload cannot inherit arbitrary descriptors.
 * Control-mode launches therefore run `control-bridge.js` inside MXC; the
 * bridge creates a fresh fd 7 for the real target and relays bytes over MXC's
 * stdio pipes.
 */
import { Socket } from 'node:net'
import { fileURLToPath } from 'node:url'

export const SUBPROCESS_CONTROL_ENV = 'DSH_SUBPROCESS_CONTROL'
export const SUBPROCESS_CONTROL_MARKER = 'pipe'
export const SUBPROCESS_CONTROL_FD = 7
export const SUBPROCESS_CONTROL_BRIDGE_PATH = fileURLToPath(
  new URL('./control-bridge.js', import.meta.url),
)

/**
 * Whether the runner environment requests a DSH subprocess control pipe.
 *
 * @param {Record<string, string | undefined>} [environment]
 */
export function isSubprocessControlRequested(environment = process.env) {
  return environment[SUBPROCESS_CONTROL_ENV] === SUBPROCESS_CONTROL_MARKER
}

/**
 * Wrap the inherited DSH control pipe (fd 7) in a Node socket.
 *
 * The socket owns fd 7; closing the socket closes our end of the pipe. The
 * DSH marker environment is intentionally left intact for the workload: the
 * in-container bridge uses it to tell the target that its own fd 7 is ready.
 *
 * @returns {Socket}
 */
export function openSubprocessControlChannel() {
  return new Socket({
    fd: SUBPROCESS_CONTROL_FD,
    readable: true,
    writable: true,
    allowHalfOpen: true,
  })
}

/**
 * Build the MXC command argv for a control-mode launch.
 *
 * The bridge receives the original caller argv unchanged after `--`, so path
 * quoting and argument boundaries are resolved by the same Windows command-line
 * serializer the direct launch uses.
 *
 * @param {readonly string[]} argv - validated caller argv.
 * @param {{nodeExecutable?: string, bridgePath?: string}} [options]
 * @returns {string[]}
 */
export function buildControlBridgeArgv(argv, {
  nodeExecutable = process.execPath,
  bridgePath = SUBPROCESS_CONTROL_BRIDGE_PATH,
} = {}) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new Error('control bridge requires a caller argv')
  }
  if (typeof nodeExecutable !== 'string' || nodeExecutable.length === 0 || nodeExecutable.includes('\0')) {
    throw new Error('control bridge requires a valid Node executable path')
  }
  if (typeof bridgePath !== 'string' || bridgePath.length === 0 || bridgePath.includes('\0')) {
    throw new Error('control bridge requires a valid bridge script path')
  }
  return [nodeExecutable, bridgePath, '--', ...argv]
}
