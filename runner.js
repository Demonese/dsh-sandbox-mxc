/**
 * MXC runner entry.
 *
 * Interface:
 *   node runner.js --policy <base64url-json> -- <caller argv...>
 *
 * The runner validates the payload, builds a BaseContainer ContainerRequest,
 * probes the concrete request for T1 facts (BaseContainer tier, no DACL
 * augmentation, BaseContainer API and host-loopback support), launches the
 * workload through `@microsoft/mxc-sdk` with inherited stdio, and exits with
 * the workload's exit code. The provider owns the expensive host/backend
 * discovery; probing the request here is fast and reflects the actual launch.
 * Any failure before the workload starts uses the runner-failure contract in
 * `src/contract.js` (`mxc-runner: ` prefix, exit 127). Failures after start
 * never emit that prefix, so DSH cannot misclassify a workload as a startup
 * failure.
 */
import { RUNNER_FAILURE_EXIT, RUNNER_FAILURE_PREFIX } from './src/contract.js'
import { errorDetail } from './src/errors.js'
import { buildWorkloadRequest } from './src/runner-request.js'
import { parseRunnerArguments } from './src/runner-cli.js'
import { decodeRunnerPolicy } from './src/runner-policy.js'
import { loadMxcSdk, probeBaseContainerRequest } from './src/t1.js'

/** Set only after an MXC workload process has actually been created. */
let started = false

/** Caller-visible signal values, when a console delivers one to the runner. */
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK']

let signalHandlersInstalled = false
let interrupted = false
let processHandle

function onSignal() {
  interrupted = true
  try {
    processHandle?.kill()
  } catch {
    // The handle may already be settling or disposed; wait() still settles.
  }
}

function installSignalHandlers() {
  if (signalHandlersInstalled) return
  for (const signal of FORWARDED_SIGNALS) process.on(signal, onSignal)
  signalHandlersInstalled = true
}

function removeSignalHandlers() {
  if (!signalHandlersInstalled) return
  for (const signal of FORWARDED_SIGNALS) process.off(signal, onSignal)
  signalHandlersInstalled = false
}

async function run() {
  const invocation = parseRunnerArguments(process.argv.slice(2))
  const policy = decodeRunnerPolicy(invocation.encodedPolicy)
  const request = buildWorkloadRequest({
    policy,
    argv: invocation.argv,
    cwd: process.cwd(),
    environment: process.env,
  })

  const sdk = await loadMxcSdk()
  probeBaseContainerRequest(sdk, request)

  installSignalHandlers()
  let handle
  try {
    handle = await sdk.spawnWithExtendedOptions(request, { stdio: 'inherit' })
    started = true
    processHandle = handle
    if (interrupted) handle.kill()
    const result = await handle.wait()
    if (result === null || typeof result !== 'object' || !Number.isInteger(result.exitCode)) {
      throw new Error(`MXC workload wait returned an invalid exit code: ${errorDetail(result?.exitCode)}`)
    }
    return result.exitCode
  } finally {
    processHandle = undefined
    removeSignalHandlers()
    try {
      handle?.dispose()
    } catch {
      // Disposal only releases runner-local resources; never mask the exit code.
    }
  }
}

run().then(
  exitCode => {
    process.exitCode = exitCode
  },
  error => {
    if (started) {
      // The workload may have run and produced output; only emit a neutral
      // post-start diagnostic and never the startup-failure prefix/exit code.
      process.stderr.write(`mxc: workload lifecycle error: ${errorDetail(error)}\n`)
      process.exitCode = 1
      return
    }
    process.stderr.write(`${RUNNER_FAILURE_PREFIX}${errorDetail(error)}\n`)
    process.exitCode = RUNNER_FAILURE_EXIT
  },
)
