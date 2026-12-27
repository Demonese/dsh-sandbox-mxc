/**
 * Direct invocation of the bundled `wxc-exec.exe`.
 *
 * The binary is shipped in `bin/` and is independent of `@microsoft/mxc-sdk`
 * at runtime. Probes use `--probe`; workloads receive their exact one-shot
 * config through `MXC_CONFIG_BASE64` and `--config-env`, keeping the config out
 * of the process command line. Normal runs inherit stdin and stdout; stderr
 * is piped (and relayed by the caller) so the runner can inspect wxc-exec's
 * final error envelope. Control runs receive pipes for all three streams.
 */
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { errorDetail } from './errors.js'

/** Path of the executable vendored in this package's bin directory. */
export const WXC_EXECUTABLE_PATH = fileURLToPath(new URL('../bin/wxc-exec.exe', import.meta.url))

/** Environment variable carrying the base64-encoded one-shot config. */
export const WXC_CONFIG_ENV = 'MXC_CONFIG_BASE64'

/** Bound for the synchronous CLI probes (mirrors the SDK's 5s wxc probe). */
export const WXC_PROBE_TIMEOUT_MS = 5000

/** Upper bound for the JSON emitted by a probe. */
const MAX_PROBE_OUTPUT_BYTES = 4 * 1024 * 1024

/**
 * Build the process environment for a wxc-exec invocation.
 *
 * @param {Record<string, unknown>} [config] - one-shot config; omitted for a host probe.
 * @param {NodeJS.ProcessEnv} [base] - environment to extend.
 * @returns {NodeJS.ProcessEnv} environment for the child process.
 */
export function buildWxcEnvironment(config, base = process.env) {
  const environment = { ...base }
  if (config !== undefined) {
    environment[WXC_CONFIG_ENV] = Buffer.from(JSON.stringify(config), 'utf8').toString('base64')
  }
  return environment
}

function probeError(stdout, stderr) {
  const text = (stderr ?? '').trim() || (stdout ?? '').trim()
  return errorDetail(text.length > 0 ? text : 'no diagnostic output')
}

/**
 * Run `wxc-exec.exe --probe`, optionally with a concrete one-shot config.
 *
 * The host form reports ProcessContainer/BaseContainer capabilities. The
 * request form validates that the supplied config can be enforced.
 *
 * @param {Record<string, unknown>} [config] - config for a request probe.
 * @returns {Record<string, unknown>} parsed probe JSON.
 * @throws {Error} when wxc-exec cannot run, times out, or returns no usable JSON.
 */
export function probeWxc(config) {
  const args = ['--probe']
  if (config !== undefined) args.push('--config-env')
  const result = spawnSync(WXC_EXECUTABLE_PATH, args, {
    env: buildWxcEnvironment(config),
    encoding: 'utf8',
    windowsHide: true,
    timeout: WXC_PROBE_TIMEOUT_MS,
    maxBuffer: MAX_PROBE_OUTPUT_BYTES,
  })
  if (result.error !== undefined) {
    const reason = result.error.code === 'ETIMEDOUT'
      ? `timed out after ${WXC_PROBE_TIMEOUT_MS}ms`
      : errorDetail(result.error)
    throw new Error(`cannot run ${WXC_EXECUTABLE_PATH}: ${reason}`)
  }
  const stdout = (result.stdout ?? '').trim()
  let parsed
  if (stdout.length > 0) {
    try {
      parsed = JSON.parse(stdout)
    } catch (error) {
      throw new Error(`wxc-exec --probe returned invalid JSON: ${errorDetail(error)}`)
    }
  }
  if (result.status !== 0) {
    // A rejected request may still print the structured probe result with an
    // `error` field. Return it so the T1 guard can report the native reason;
    // otherwise include the CLI diagnostics in the thrown message.
    if (parsed !== null && typeof parsed === 'object' && parsed.error !== undefined) return parsed
    throw new Error(
      `wxc-exec --probe exited with code ${String(result.status)}: ${probeError(stdout, result.stderr)}`,
    )
  }
  if (parsed === undefined) {
    throw new Error('wxc-exec --probe returned no JSON output')
  }
  return parsed
}

/**
 * Start a confined workload through `wxc-exec.exe --config-env`.
 *
 * Resolves after Node has spawned the wxc-exec process. Later sandbox startup
 * failures inside wxc-exec surface as that process's exit code and stderr.
 * The returned handle mirrors the subset of the SDK process interface the
 * runner and control proxy use.
 *
 * @param {Record<string, unknown>} config - one-shot config.
 * @param {{ stdio?: 'inherit' | 'pipes', captureStderr?: boolean }} [options] - stdio mode;
 *   `captureStderr` additionally pipes stderr when `stdio` is `'inherit'`.
 * @returns {Promise<{ standardInput: import('node:stream').Writable | null, standardOutput: import('node:stream').Readable | null, standardError: import('node:stream').Readable | null, wait: () => Promise<{ exitCode: number, signal: NodeJS.Signals | null }>, kill: () => void, dispose: () => void }>} process handle.
 * @throws {Error} when Node cannot spawn the executable.
 */
export async function spawnWxc(config, { stdio = 'pipes', captureStderr = false } = {}) {
  if (stdio !== 'inherit' && stdio !== 'pipes') {
    throw new TypeError("stdio must be 'inherit' or 'pipes'")
  }
  if (typeof captureStderr !== 'boolean') {
    throw new TypeError('captureStderr must be a boolean')
  }
  const child = spawn(WXC_EXECUTABLE_PATH, ['--config-env'], {
    env: buildWxcEnvironment(config),
    // The SDK calls this mode 'pipes'; Node's spawn option is 'pipe'.
    stdio: stdio === 'pipes'
      ? 'pipe'
      : captureStderr
        ? ['inherit', 'inherit', 'pipe']
        : 'inherit',
    windowsHide: true,
  })
  const exited = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  await new Promise((resolve, reject) => {
    const onSpawn = () => {
      child.off('error', onError)
      resolve()
    }
    const onError = error => {
      child.off('spawn', onSpawn)
      reject(new Error(`cannot start ${WXC_EXECUTABLE_PATH}: ${errorDetail(error)}`))
    }
    child.once('spawn', onSpawn)
    child.once('error', onError)
  })
  let disposed = false
  return {
    standardInput: child.stdin,
    standardOutput: child.stdout,
    standardError: child.stderr,
    async wait() {
      const { code, signal } = await exited
      // A signaled wxc-exec has no numeric exit code. Use 1 so the runner
      // still reports a normal integer exit instead of inventing signal
      // semantics DSH's runner protocol does not carry.
      return { exitCode: code ?? 1, signal }
    },
    kill() {
      try {
        child.kill()
      } catch {
        // The process may have already exited; wait() still settles.
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill()
        } catch {
          // The process may have already exited.
        }
      }
    },
  }
}
