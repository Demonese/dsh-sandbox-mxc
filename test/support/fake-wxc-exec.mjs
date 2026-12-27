/**
 * Test-only stand-in for `src/wxc-exec.js`.
 *
 * Redirected by fake-wxc-hook.mjs so provider and runner failure tests can
 * exercise host/request probes and workload lifecycles without real MXC.
 * Behavior comes from globalThis.__DSH_WXC_FAKE__ (or DSH_WXC_FAKE at process
 * start); event logging goes to DSH_WXC_FAKE_LOG.
 */
import { appendFileSync } from 'node:fs'

const initialBehavior = process.env.DSH_WXC_FAKE ?? 'good'

export const WXC_EXECUTABLE_PATH = '<fake-wxc-exec>'
export const WXC_CONFIG_ENV = 'MXC_CONFIG_BASE64'
export const WXC_PROBE_TIMEOUT_MS = 5000

export function buildWxcEnvironment(config, base = process.env) {
  const environment = { ...base }
  if (config !== undefined) environment[WXC_CONFIG_ENV] = Buffer.from(JSON.stringify(config), 'utf8').toString('base64')
  return environment
}

const goodUiCapabilities = {
  canBlockClipboardRead: true,
  canBlockClipboardWrite: true,
  canBlockInputInjection: true,
  canBlockInputMethodChanges: true,
  canBlockExternalUiObjects: true,
  canBlockGlobalUiNamespace: true,
  canBlockDesktopSwitching: true,
  canBlockLogoffOrShutdown: true,
  canBlockSystemParameterChanges: true,
  canBlockDisplaySettingsChanges: true,
}

const goodProbe = () => ({
  error: undefined,
  tier: 'base-container',
  needsDaclAugmentation: false,
  warnings: [],
  probes: {
    baseContainerApiPresent: true,
    baseContainerSupportsIngressHostLoopbackAllow: true,
    uiCapabilities: { ...goodUiCapabilities },
  },
})

function state() {
  if (globalThis.__DSH_WXC_FAKE__ === undefined) {
    globalThis.__DSH_WXC_FAKE__ = { behavior: initialBehavior }
  }
  return globalThis.__DSH_WXC_FAKE__
}

function log(event) {
  const file = process.env.DSH_WXC_FAKE_LOG
  if (file !== undefined && file.length > 0) appendFileSync(file, `${event}\n`)
}

function behavior() {
  return state().behavior
}

function simulateSlowHost(mode) {
  if (mode === 'slow-host' || mode === 'slow-host-unsupported') {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
  }
}

function uiUnsupportedProbe(capability = 'canBlockClipboardRead') {
  return {
    ...goodProbe(),
    probes: {
      ...goodProbe().probes,
      uiCapabilities: { ...goodUiCapabilities, [capability]: false },
    },
  }
}

export function probeWxc(config) {
  const mode = behavior()
  if (mode === 'host-aborts-caller') state().abort?.()
  simulateSlowHost(mode)

  if (config === undefined) {
    log('host-probe')
    if (mode === 'host-throw') throw new Error('fake host probe exploded\nsecond line')
    if (mode === 'host-unsupported' || mode === 'slow-host-unsupported') {
      return { ...goodProbe(), error: { code: 'unsupported', message: 'fake host is unsupported' } }
    }
    if (mode === 'ui-unsupported') return uiUnsupportedProbe('canBlockInputInjection')
    return goodProbe()
  }

  log('probe')
  if (mode === 'probe-throw') throw new Error('fake probe exploded\nsecond line')
  if (mode === 'probe-ui-unsupported') return uiUnsupportedProbe()
  return goodProbe()
}

export async function spawnWxc() {
  log('spawn')
  const mode = behavior()
  if (mode === 'spawn-reject' || mode === 'spawn-async-reject') {
    throw new Error('fake spawn refused\nsecond line')
  }

  process.stdout.write('fake workload started\n')
  if (mode === 'signal-during-spawn') {
    let resolveWait
    const waiting = new Promise(resolve => {
      resolveWait = resolve
    })
    let timer
    const handle = {
      standardInput: null,
      standardOutput: null,
      standardError: null,
      wait() {
        log('wait')
        return waiting
      },
      kill() {
        log('kill')
        clearTimeout(timer)
        resolveWait({ exitCode: 130 })
      },
      dispose() {
        log('dispose')
      },
    }
    timer = setTimeout(() => resolveWait({ exitCode: 5 }), 500)
    // The runner installs signal handlers before spawn; emitting here covers a
    // signal that arrives before the handle is installed.
    process.emit('SIGINT')
    return handle
  }

  if (mode === 'signal-after-start-kill-throws') {
    setImmediate(() => process.emit('SIGINT'))
  }

  return {
    standardInput: null,
    standardOutput: null,
    standardError: null,
    async wait() {
      log('wait')
      if (mode === 'wait-reject' || mode === 'wait-reject-dispose-throw') {
        throw new Error('fake wait exploded\nsecond line')
      }
      if (mode === 'exit-127') return { exitCode: 127 }
      if (mode === 'dispose-throw') return { exitCode: 7 }
      if (mode === 'wait-invalid') return {}
      if (mode === 'signal-after-start-kill-throws') {
        await new Promise(resolve => setTimeout(resolve, 20))
        return { exitCode: 6 }
      }
      return { exitCode: 0 }
    },
    kill() {
      log('kill')
      if (mode === 'signal-after-start-kill-throws') throw new Error('fake kill exploded')
    },
    dispose() {
      log('dispose')
      if (mode === 'dispose-throw' || mode === 'wait-reject-dispose-throw') {
        throw new Error('fake dispose exploded')
      }
    },
  }
}
