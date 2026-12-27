/**
 * MXC runner entry.
 *
 * Interface:
 *   node runner.js --policy <base64url-json> -- <caller argv...>
 *
 * The runner validates the payload, builds a BaseContainer ContainerRequest,
 * probes the concrete request for T1 facts (BaseContainer tier, no DACL
 * augmentation, BaseContainer API and host-loopback support), launches the
 * workload through the bundled `wxc-exec.exe`, and exits with the workload's
 * exit code. Normal runs inherit stdin and stdout and relay wxc-exec's piped
 * stderr; stderr is tapped so a dispatch failure can be recognized from the
 * CLI's final error envelope. When DSH requests its subprocess control pipe
 * (`DSH_SUBPROCESS_CONTROL=pipe`, used by PTC `code run`), the runner wraps the
 * caller in `src/control-bridge.js` inside MXC and proxies the inherited fd 7
 * to the bridge over MXC stdio pipes. The provider owns the host probe; the
 * runner probes the exact launch config again so launch-time changes fail
 * closed. Failures before wxc-exec is spawned use the runner-failure contract
 * in `src/contract.js` (`mxc-runner: ` prefix, exit 127). A wxc-exec dispatch
 * failure, recognized by exit status 1 or 0xFFFFFFFF and a complete MXC error
 * envelope on the final stderr line, is normalized to that same contract.
 * Other failures after spawn use the neutral `mxc: workload lifecycle error:`
 * diagnostic. Because classification depends only on that exit status and
 * stderr, a workload that emits the same final envelope on these statuses is
 * indistinguishable from a dispatch failure.
 */
import { RUNNER_FAILURE_EXIT, RUNNER_FAILURE_PREFIX } from './src/contract.js'
import { runBridgedWorkload } from './src/control-proxy.js'
import { errorDetail } from './src/errors.js'
import { buildWorkloadRequest } from './src/runner-request.js'
import { parseRunnerArguments } from './src/runner-cli.js'
import { buildWxcConfig } from './src/wxc-config.js'
import { spawnWxc } from './src/wxc-exec.js'
import { decodeRunnerPolicy } from './src/runner-policy.js'
import {
  classifyWxcDispatchFailure,
  createWxcStderrTap,
  relayWxcStderr,
} from './src/wxc-failure.js'
import {
  isSubprocessControlRequested,
  openSubprocessControlChannel,
} from './src/subprocess-control.js'
import { probeBaseContainerRequest } from './src/base-container.js'

/** Set only after wxc-exec has actually spawned. */
let started = false

/** wxc-exec reported a dispatch failure rather than a workload exit. */
class WxcDispatchFailure extends Error {
  constructor(failure) {
    super(`${failure.code}: ${failure.message}`)
    this.name = 'WxcDispatchFailure'
  }
}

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

  const config = buildWxcConfig(request)
  probeBaseContainerRequest(config)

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
    handle = await spawnWxc(config, {
      stdio: controlRequested ? 'pipes' : 'inherit',
      captureStderr: !controlRequested,
    })
    started = true
    processHandle = handle
    if (interrupted) handle.kill()
    let finalStderrLine
    let result
    if (controlRequested) {
      if (handle.standardError === null || handle.standardError === undefined) {
        throw new Error('MXC process did not expose the stderr pipe required for control mode')
      }
      const tap = createWxcStderrTap()
      handle.standardError.on('error', error => tap.stream.destroy(error))
      handle.standardError.pipe(tap.stream)
      result = await runBridgedWorkload({
        handle,
        controlSocket,
        errorStream: tap.stream,
      })
      finalStderrLine = () => tap.finalLine()
    } else {
      if (handle.standardError === null || handle.standardError === undefined) {
        throw new Error('MXC process did not expose the stderr pipe required for launch classification')
      }
      const relay = relayWxcStderr(handle.standardError)
      result = await handle.wait()
      await relay.done
      finalStderrLine = () => relay.finalLine()
    }
    if (result === null || typeof result !== 'object' || !Number.isInteger(result.exitCode)) {
      throw new Error(`MXC workload wait returned an invalid exit code: ${errorDetail(result?.exitCode)}`)
    }
    const dispatchFailure = classifyWxcDispatchFailure(result.exitCode, finalStderrLine())
    if (dispatchFailure !== undefined) throw new WxcDispatchFailure(dispatchFailure)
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
    if (!started || error instanceof WxcDispatchFailure) {
      process.stderr.write(`${RUNNER_FAILURE_PREFIX}${errorDetail(error)}\n`)
      process.exitCode = RUNNER_FAILURE_EXIT
      return
    }
    // The workload may have run and produced output; only emit a neutral
    // post-start diagnostic and never the startup-failure prefix/exit code.
    process.stderr.write(`mxc: workload lifecycle error: ${errorDetail(error)}\n`)
    process.exitCode = 1
  },
)
