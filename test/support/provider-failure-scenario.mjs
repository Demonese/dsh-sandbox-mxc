/**
 * Child-process scenario for provider host-preflight failure and cache tests.
 *
 * Usage: node --import fake-mxc-hook.mjs provider-failure-scenario.mjs <mode> <workspace>
 *
 * Modes: host-unsupported, platform-throw, backends-throw, ui-unsupported,
 * import-fail, concurrent-good, concurrent-failure, wrapper-limit,
 * abort-during-verification.
 */
import { findDshRuntimeRoot, registerDshPeers } from './dsh-runtime.mjs'

const [mode, workspace] = process.argv.slice(2)
if (mode === undefined || workspace === undefined) {
  console.error('expected <mode> <workspace>')
  process.exit(2)
}
const runtimeRoot = findDshRuntimeRoot()
if (runtimeRoot === undefined) {
  console.error('DSH peer packages are unavailable')
  process.exit(2)
}
registerDshPeers(runtimeRoot)

if (mode !== 'import-fail'
  && mode !== 'concurrent-good'
  && mode !== 'concurrent-failure'
  && mode !== 'wrapper-limit'
  && mode !== 'abort-during-verification') {
  globalThis.__DSH_MXC_FAKE__ = { behavior: mode }
}

const { Context } = await import('@deepseek-ai/cordis')
const { default: MxcSandboxProvider } = await import('../../index.js')
const ctx = new Context()
const fiber = ctx.plugin(MxcSandboxProvider)
await fiber
try {
  const argv = ['cmd.exe', '/c', 'exit', '0']
  const policy = { mode: 'read-only', workspaceRoot: workspace, additionalWritableRoots: [] }
  const confine = () => ctx.sandbox.confine(argv, policy)
  let output

  if (mode === 'concurrent-good') {
    globalThis.__DSH_MXC_FAKE__ = { behavior: 'slow-host' }
    const results = await Promise.all([0, 1, 2].map(() => confine()))
    output = {
      mode,
      argvs: results.map(result => result.argv),
      enforcements: results.map(result => result.enforcement),
    }
  } else if (mode === 'concurrent-failure') {
    globalThis.__DSH_MXC_FAKE__ = { behavior: 'slow-host-unsupported' }
    const errors = await Promise.all([0, 1, 2].map(async () => {
      try {
        await confine()
        return undefined
      } catch (error) {
        return { name: error?.name, code: error?.code, message: error?.message }
      }
    }))
    globalThis.__DSH_MXC_FAKE__.behavior = 'good'
    const second = await confine()
    globalThis.__DSH_MXC_FAKE__.behavior = 'slow-host-unsupported'
    const third = await confine()
    output = {
      mode,
      errors,
      second: { argv: second.argv, enforcement: second.enforcement },
      third: { argv: third.argv },
    }
  } else if (mode === 'wrapper-limit') {
    globalThis.__DSH_MXC_FAKE__ = { behavior: 'good' }
    const { fileURLToPath } = await import('node:url')
    const { MAX_WINDOWS_COMMAND_LINE_CHARS, toWindowsCommandLine } = await import('../../src/win32-command.js')
    const { buildRunnerPolicy } = await import('../../src/policy.js')
    const { withHostLocalAppData } = await import('../../src/local-app-data.js')
    const { encodeRunnerPolicy } = await import('../../src/runner-policy.js')
    const encoded = encodeRunnerPolicy(withHostLocalAppData(buildRunnerPolicy(policy)))
    const prefix = [
      process.execPath,
      fileURLToPath(new URL('../../runner.js', import.meta.url)),
      '--policy',
      encoded,
      '--',
    ]
    const prefixLine = toWindowsCommandLine(prefix)
    const callerPrefix = [process.execPath, '-e', '0']
    const callerPrefixLine = toWindowsCommandLine(callerPrefix)
    const maxCallerLine = MAX_WINDOWS_COMMAND_LINE_CHARS - prefixLine.length - 1
    const padding = maxCallerLine - callerPrefixLine.length - 1
    if (padding < 1) throw new Error('not enough room for the wrapper-limit scenario')
    const overCaller = [...callerPrefix, 'x'.repeat(padding + 1)]
    const justFitsCaller = [...callerPrefix, 'x'.repeat(padding)]
    const overCallerLineLength = toWindowsCommandLine(overCaller).length
    const justFitsCallerLineLength = toWindowsCommandLine(justFitsCaller).length
    if (overCallerLineLength !== maxCallerLine + 1) {
      throw new Error('over-limit caller argv was not constructed as intended')
    }
    if (overCallerLineLength > MAX_WINDOWS_COMMAND_LINE_CHARS) {
      throw new Error('over-limit caller argv must still fit the caller-only limit')
    }

    let overError
    try {
      await ctx.sandbox.confine(overCaller, policy)
    } catch (error) {
      overError = { name: error?.name, code: error?.code, message: error?.message }
    }
    const fitted = await ctx.sandbox.confine(justFitsCaller, policy)
    output = {
      mode,
      prefixLineLength: prefixLine.length,
      maxCallerLine,
      overCallerLineLength,
      justFitsCallerLineLength,
      overError,
      fittedWrapperLineLength: toWindowsCommandLine(fitted.argv).length,
    }
  } else if (mode === 'abort-during-verification') {
    const controller = new AbortController()
    // Abort from inside the shared host probe, simulating a signal that
    // arrives while verification is in flight. One slow preflight still
    // must serve the two non-aborted callers.
    globalThis.__DSH_MXC_FAKE__ = {
      behavior: 'host-aborts-caller',
      abort: () => controller.abort(),
    }
    const results = await Promise.allSettled([
      ctx.sandbox.confine(argv, policy, controller.signal),
      confine(),
      confine(),
    ])
    output = {
      mode,
      results: results.map(result => result.status === 'fulfilled'
        ? { status: 'fulfilled', enforcement: result.value.enforcement }
        : { status: 'rejected', name: result.reason?.name, code: result.reason?.code }),
    }
  } else {
    let firstError
    try {
      await confine()
    } catch (error) {
      firstError = { name: error?.name, code: error?.code, message: error?.message }
    }

    let second
    let third
    if (mode !== 'import-fail') {
      // A failed preflight must not be cached: the next call should preflight
      // again and succeed. A successful preflight must be cached: the third
      // call should skip preflight even while the fake behaves as unsupported.
      globalThis.__DSH_MXC_FAKE__.behavior = 'good'
      second = await confine()
      globalThis.__DSH_MXC_FAKE__.behavior = mode
      third = await confine()
    }

    output = {
      mode,
      firstError,
      second: second === undefined ? undefined : {
        argv: second.argv,
        enforcement: second.enforcement,
        denialSignatures: second.denialSignatures,
        runnerFailureRules: second.runnerFailureRules,
      },
      third: third === undefined ? undefined : { argv: third.argv },
    }
  }

  console.log(JSON.stringify(output))
} finally {
  await fiber.dispose()
}
