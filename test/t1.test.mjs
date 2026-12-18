import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BaseContainerGuardError,
  HOST_LOOPBACK_CAPABILITY,
  REQUIRED_UI_CAPABILITIES,
  assertAvailableBackends,
  assertPlatformSupport,
  assertRequestProbe,
  loadMxcSdk,
  preflightBaseContainerHost,
  probeBaseContainerRequest,
} from '../src/t1.js'

const goodUiCapabilities = () => ({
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
})

const goodSupport = () => ({
  isSupported: true,
  availableMethods: ['processcontainer', 'isolation_session', 'hyperlight'],
  isolationTier: 'base-container',
  uiCapabilities: goodUiCapabilities(),
})

const goodBackends = () => [
  { backend: 'processcontainer', tier: 'base-container', capabilities: [HOST_LOOPBACK_CAPABILITY, 'filesystemDeniedPaths'] },
  { backend: 'isolation_session' },
]

const goodProbe = () => ({
  error: undefined,
  tier: 'base-container',
  needsDaclAugmentation: false,
  warnings: [],
  probes: {
    baseContainerApiPresent: true,
    baseContainerSupportsDenyPaths: true,
    baseContainerSupportsEnumeratePaths: true,
    baseContainerSupportsIngressHostLoopbackAllow: true,
    baseContainerSupportsIdentitylessLoopbackProxy: true,
    uiCapabilities: goodUiCapabilities(),
  },
})

test('accepts BaseContainer T1 host support and backend facts', () => {
  assert.doesNotThrow(() => assertPlatformSupport(goodSupport()))
  assert.doesNotThrow(() => assertAvailableBackends(goodBackends()))
  assert.doesNotThrow(() => assertAvailableBackends([...goodBackends(), goodBackends()[0]]))
})

test('rejects every non-BaseContainer host support shape', () => {
  for (const support of [
    undefined,
    null,
    { ...goodSupport(), isSupported: false },
    { ...goodSupport(), availableMethods: ['isolation_session', 'hyperlight'] },
    { ...goodSupport(), availableMethods: undefined },
    { ...goodSupport(), availableMethods: 'processcontainer' },
    { ...goodSupport(), isolationTier: undefined },
    { ...goodSupport(), isolationTier: 'appcontainer-dacl' },
    { ...goodSupport(), isolationTier: 'appcontainer-bfs' },
    { ...goodSupport(), uiCapabilities: undefined },
    { ...goodSupport(), uiCapabilities: null },
    ...REQUIRED_UI_CAPABILITIES.map(capability => ({
      ...goodSupport(),
      uiCapabilities: { ...goodUiCapabilities(), [capability]: false },
    })),
    ...REQUIRED_UI_CAPABILITIES.map(capability => ({
      ...goodSupport(),
      uiCapabilities: { ...goodUiCapabilities(), [capability]: undefined },
    })),
  ]) {
    assert.throws(() => assertPlatformSupport(support), BaseContainerGuardError)
  }
})

test('rejects any ProcessContainer entry that is not BaseContainer or lacks loopback allow', () => {
  for (const backends of [
    undefined,
    [],
    null,
    [{ backend: 'isolation_session', tier: 'base-container', capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: undefined, capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: 'appcontainer-bfs', capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: 'appcontainer-dacl', capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: 'base-container' }],
    [{ backend: 'processcontainer', tier: 'base-container', capabilities: [] }],
    [{ backend: 'processcontainer', tier: 'base-container', capabilities: ['filesystemDeniedPaths'] }],
    [
      ...goodBackends(),
      { backend: 'processcontainer', tier: 'appcontainer-dacl', capabilities: [HOST_LOOPBACK_CAPABILITY] },
    ],
    [
      ...goodBackends(),
      { backend: 'processcontainer', tier: 'base-container', capabilities: [] },
    ],
  ]) {
    assert.throws(() => assertAvailableBackends(backends), BaseContainerGuardError)
  }
})

test('accepts a concrete request probe only with BaseContainer facts', () => {
  assert.doesNotThrow(() => assertRequestProbe(goodProbe()))
  // Warnings are diagnostics for optional capabilities (currently identity-less
  // loopback proxy query failures), not T1 tier facts; explicit facts decide.
  assert.doesNotThrow(() => assertRequestProbe({
    ...goodProbe(),
    error: null,
    warnings: ['failed to query identity-less loopback proxy support: unavailable'],
  }))
  assert.doesNotThrow(() => assertPlatformSupport({
    ...goodSupport(),
    isolationWarnings: ['failed to query identity-less loopback proxy support: unavailable'],
  }))
  assert.doesNotThrow(() => assertAvailableBackends([{
    backend: 'processcontainer',
    tier: 'base-container',
    capabilities: [HOST_LOOPBACK_CAPABILITY],
    warnings: ['optional capability unavailable'],
  }]))
})

test('rejects request probes that indicate fallback, DACL augmentation, or missing APIs', () => {
  const invalid = [
    undefined,
    null,
    { ...goodProbe(), error: 'host is unsupported' },
    { ...goodProbe(), tier: 'appcontainer-dacl' },
    { ...goodProbe(), tier: undefined },
    { ...goodProbe(), needsDaclAugmentation: true },
    { ...goodProbe(), needsDaclAugmentation: undefined },
    { ...goodProbe(), probes: undefined },
    { ...goodProbe(), probes: { ...goodProbe().probes, baseContainerApiPresent: false } },
    { ...goodProbe(), probes: { ...goodProbe().probes, baseContainerSupportsIngressHostLoopbackAllow: false } },
    { ...goodProbe(), probes: { ...goodProbe().probes, baseContainerSupportsIngressHostLoopbackAllow: undefined } },
    { ...goodProbe(), probes: { ...goodProbe().probes, uiCapabilities: undefined } },
    ...REQUIRED_UI_CAPABILITIES.map(capability => ({
      ...goodProbe(),
      probes: {
        ...goodProbe().probes,
        uiCapabilities: { ...goodUiCapabilities(), [capability]: false },
      },
    })),
  ]
  for (const probe of invalid) {
    assert.throws(() => assertRequestProbe(probe), BaseContainerGuardError)
  }
  assert.throws(() => assertRequestProbe({
    ...goodProbe(),
    error: { code: 'E_PROBE', message: 'probe failed\nsecond line' },
  }), /E_PROBE: probe failed second line/u)
})

test('host preflight is Windows-only and wraps SDK probe failures', () => {
  const goodSdk = {
    getPlatformSupport: goodSupport,
    getAvailableBackends: goodBackends,
  }
  assert.doesNotThrow(() => preflightBaseContainerHost(goodSdk, 'win32'))
  assert.throws(() => preflightBaseContainerHost(goodSdk, 'linux'), BaseContainerGuardError)
  assert.throws(() => preflightBaseContainerHost({
    getPlatformSupport() {
      throw new Error('native probe failed')
    },
    getAvailableBackends: goodBackends,
  }, 'win32'), /native probe failed/)
  assert.throws(() => preflightBaseContainerHost({
    getPlatformSupport: goodSupport,
    getAvailableBackends() {
      throw new Error('backend discovery failed')
    },
  }, 'win32'), /backend discovery failed/)
  assert.throws(() => preflightBaseContainerHost({}, 'win32'), BaseContainerGuardError)
})

test('request probe wraps thrown SDK errors and enforces T1 facts', () => {
  assert.doesNotThrow(() => probeBaseContainerRequest({ probe: goodProbe }, {}))
  assert.throws(() => probeBaseContainerRequest({}, {}), BaseContainerGuardError)
  assert.throws(() => probeBaseContainerRequest(null, {}), BaseContainerGuardError)
  assert.throws(() => probeBaseContainerRequest({
    probe() {
      throw new Error('probe rejected request')
    },
  }, {}), /probe rejected request/)
  assert.throws(() => probeBaseContainerRequest({
    probe: () => ({ ...goodProbe(), tier: 'appcontainer-bfs' }),
  }, {}), BaseContainerGuardError)
})

test('loads the installed MXC SDK and verifies its required BaseContainer exports', async () => {
  const sdk = await loadMxcSdk()
  for (const name of ['getPlatformSupport', 'getAvailableBackends', 'probe', 'spawnWithExtendedOptions']) {
    assert.equal(typeof sdk[name], 'function', `${name} must be exported by the MXC SDK`)
  }
})

test('guard errors are single-line', () => {
  for (const invoke of [
    () => assertPlatformSupport({ ...goodSupport(), isolationTier: 'x\ny' }),
    () => assertRequestProbe({ ...goodProbe(), error: 'line1\nline2' }),
  ]) {
    try {
      invoke()
      assert.fail('expected a guard error')
    } catch (error) {
      assert.ok(error instanceof BaseContainerGuardError)
      assert.equal(/\r|\n/u.test(error.message), false)
    }
  }
})
