/**
 * Test-only stand-in for `@microsoft/mxc-sdk/v1`.
 *
 * It lets tests exercise provider and runner failure classification without a
 * real BaseContainer launch. Tests control it through
 * `globalThis.__DSH_MXC_FAKE__.behavior` (or `DSH_MXC_FAKE` at process start);
 * optional event logging goes to `DSH_MXC_FAKE_LOG`.
 */
import { appendFileSync } from 'node:fs'

const initialBehavior = process.env.DSH_MXC_FAKE ?? 'good'
if (initialBehavior === 'import-fail') throw new Error('fake sdk import exploded')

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

const goodSupport = {
  isSupported: true,
  availableMethods: ['processcontainer', 'isolation_session', 'hyperlight'],
  isolationTier: 'base-container',
  uiCapabilities: goodUiCapabilities,
}

const goodBackends = [
  { backend: 'processcontainer', tier: 'base-container', capabilities: ['ingressHostLoopbackAllow'] },
  { backend: 'isolation_session' },
]

const goodProbe = {
  error: undefined,
  tier: 'base-container',
  needsDaclAugmentation: false,
  warnings: [],
  probes: {
    baseContainerApiPresent: true,
    baseContainerSupportsIngressHostLoopbackAllow: true,
    uiCapabilities: goodUiCapabilities,
  },
}

function state() {
  if (globalThis.__DSH_MXC_FAKE__ === undefined) {
    globalThis.__DSH_MXC_FAKE__ = { behavior: initialBehavior }
  }
  return globalThis.__DSH_MXC_FAKE__
}

function log(event) {
  const file = process.env.DSH_MXC_FAKE_LOG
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

export function getPlatformSupport() {
  log('platform-support')
  const mode = behavior()
  if (mode === 'host-aborts-caller') state().abort?.()
  simulateSlowHost(mode)
  if (mode === 'platform-throw') throw new Error('fake platform support exploded')
  if (mode === 'host-unsupported' || mode === 'slow-host-unsupported') {
    return { ...goodSupport, isSupported: false }
  }
  if (mode === 'ui-unsupported') {
    return {
      ...goodSupport,
      uiCapabilities: { ...goodUiCapabilities, canBlockInputInjection: false },
    }
  }
  return { ...goodSupport, uiCapabilities: { ...goodUiCapabilities } }
}

export function getAvailableBackends() {
  log('available-backends')
  if (behavior() === 'backends-throw') throw new Error('fake backend discovery exploded')
  return goodBackends.map(entry => ({ ...entry, capabilities: [...(entry.capabilities ?? [])] }))
}

export function probe() {
  log('probe')
  const mode = behavior()
  if (mode === 'probe-throw') throw new Error('fake probe exploded\nsecond line')
  if (mode === 'probe-ui-unsupported') {
    return {
      ...goodProbe,
      warnings: [...goodProbe.warnings],
      probes: {
        ...goodProbe.probes,
        uiCapabilities: { ...goodUiCapabilities, canBlockClipboardRead: false },
      },
    }
  }
  return {
    ...goodProbe,
    warnings: [...goodProbe.warnings],
    probes: { ...goodProbe.probes, uiCapabilities: { ...goodUiCapabilities } },
  }
}

export async function spawnWithExtendedOptions() {
  log('spawn')
  const mode = behavior()
  if (mode === 'spawn-reject') throw new Error('fake spawn refused\nsecond line')
  if (mode === 'spawn-async-reject') throw new Error('fake async spawn refused\nsecond line')

  process.stdout.write('fake workload started\n')
  if (mode === 'signal-during-spawn') {
    // The runner installs its signal handlers before calling spawn; emitting
    // here exercises a signal that arrives before the handle is installed.
    let resolveWait
    const waiting = new Promise(resolve => {
      resolveWait = resolve
    })
    let timer
    const handle = {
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
    process.emit('SIGINT')
    return handle
  }
  if (mode === 'signal-after-start-kill-throws') {
    setImmediate(() => process.emit('SIGINT'))
    return {
      async wait() {
        log('wait')
        await new Promise(resolve => setTimeout(resolve, 20))
        return { exitCode: 6 }
      },
      kill() {
        log('kill')
        throw new Error('fake kill exploded')
      },
      dispose() {
        log('dispose')
      },
    }
  }
  return {
    async wait() {
      log('wait')
      if (mode === 'wait-reject' || mode === 'wait-reject-dispose-throw') {
        throw new Error('fake wait exploded\nsecond line')
      }
      if (mode === 'exit-127') return { exitCode: 127 }
      if (mode === 'dispose-throw') return { exitCode: 7 }
      if (mode === 'wait-invalid') return {}
      return { exitCode: 0 }
    },
    kill() {
      log('kill')
    },
    dispose() {
      log('dispose')
      if (mode === 'dispose-throw' || mode === 'wait-reject-dispose-throw') {
        throw new Error('fake dispose exploded')
      }
    },
  }
}
