/**
 * Planned MXC runner entry.
 *
 * The future provider will wrap caller argv roughly as:
 *   node runner.js <DSH policy flags> -- <caller argv...>
 * and this process will translate the flags into an MXC ContainerRequest,
 * execute the workload through `@microsoft/mxc-sdk` (planned dependency) with
 * inherited stdio, and exit with the workload's exit code.
 *
 * Skeleton behavior: refuse before starting anything, using the runner failure
 * contract in `src/contract.js`. This keeps the DSH seam fail-closed if
 * anything invokes the runner before the implementation lands.
 */
import { RUNNER_FAILURE_EXIT, RUNNER_FAILURE_PREFIX } from './src/contract.js'

// TODO: parse policy flags, separate the `--` argv tail, build the MXC
// ContainerRequest, run it through the MXC SDK with inherited stdio, and
// forward termination and exit status.
process.stderr.write(
  `${RUNNER_FAILURE_PREFIX}skeleton runner is not implemented; refusing to start the workload\n`,
)
process.exitCode = RUNNER_FAILURE_EXIT
