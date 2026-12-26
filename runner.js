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
 * the workload's exit code. When DSH requests its subprocess control pipe
 * (`DSH_SUBPROCESS_CONTROL=pipe`, used by PTC `code run`), the runner wraps the
 * caller in `src/control-bridge.js` inside MXC and proxies the inherited fd 7
 * to the bridge over MXC stdio pipes. The provider owns the expensive
 * host/backend discovery; probing the request here is fast and reflects the
 * actual launch. Any failure before `spawnWithExtendedOptions` returns uses the
 * runner-failure contract in `src/contract.js` (`mxc-runner: ` prefix, exit
 * 127). Failures after it returns never emit that prefix, so DSH does not
 * misclassify a workload as a startup failure. Treating a rejected spawn as a
 * pre-start failure assumes the SDK has not left a running workload.
 */
import { RUNNER_FAILURE_EXIT, RUNNER_FAILURE_PREFIX } from './src/contract.js'
import { runBridgedWorkload } from './src/control-proxy.js'
import { errorDetail } from './src/errors.js'
import { buildWorkloadRequest } from './src/runner-request.js'
import { parseRunnerArguments } from './src/runner-cli.js'
import { decodeRunnerPolicy } from './src/runner-policy.js'
import {
  isSubprocessControlRequested,
  openSubprocessControlChannel,
} from './src/subprocess-control.js'
import { loadMxcSdk, probeBaseContainerRequest } from './src/t1.js'

/** Set only after `spawnWithExtendedOptions` has returned a handle. */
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
  const controlRequested = isSubprocessControlRequested(process.env)
  const request = buildWorkloadRequest({
    policy,
    argv: invocation.argv,
    cwd: process.cwd(),
    environment: process.env,
    controlBridge: controlRequested,
  })

  const sdk = await loadMxcSdk()
  probeBaseContainerRequest(sdk, request)

  let controlSocket
  if (controlRequested) {
    // The runner is DSH's spawned target, so it inherits fd 7 here. Open it
    // before the MXC launch so the pipe is owned for the whole workload life.
    controlSocket = openSubprocessControlChannel()
    // The proxy installs the real error handler. Keep an early error from
    // becoming an uncaught exception if DSH closes the pipe during launch.
    controlSocket.on('error', () => {})
  }

  installSignalHandlers()
  let handle
  try {
    handle = await sdk.spawnWithExtendedOptions(request, {
      stdio: controlRequested ? 'pipes' : 'inherit',
    })
    started = true
    processHandle = handle
    if (interrupted) handle.kill()
    const result = controlRequested
      ? await runBridgedWorkload({ handle, controlSocket })
      : await handle.wait()
    if (result === null || typeof result !== 'object' || !Number.isInteger(result.exitCode)) {
      throw new Error(`MXC workload wait returned an invalid exit code: ${errorDetail(result?.exitCode)}`)
    }
    return result.exitCode
  } finally {
    processHandle = undefined
    removeSignalHandlers()
    if (controlSocket !== undefined && !controlSocket.destroyed) {
      try {
        controlSocket.destroy()
      } catch {
        // The proxy normally closes it; this covers launch failures.
      }
    }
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
