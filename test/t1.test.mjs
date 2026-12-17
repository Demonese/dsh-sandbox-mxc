import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BaseContainerGuardError,
  HOST_LOOPBACK_CAPABILITY,
  assertAvailableBackends,
  assertPlatformSupport,
  assertRequestProbe,
  preflightBaseContainerHost,
  probeBaseContainerRequest,
} from '../src/t1.js'

const goodSupport = () => ({
  isSupported: true,
  availableMethods: ['processcontainer', 'isolation_session', 'hyperlight'],
  isolationTier: 'base-container',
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
  },
})

test('accepts BaseContainer T1 host support and backend facts', () => {
  assert.doesNotThrow(() => assertPlatformSupport(goodSupport()))
  assert.doesNotThrow(() => assertAvailableBackends(goodBackends()))
})

test('rejects every non-BaseContainer host support shape', () => {
  for (const support of [
    undefined,
    null,
    { ...goodSupport(), isSupported: false },
    { ...goodSupport(), availableMethods: ['isolation_session', 'hyperlight'] },
    { ...goodSupport(), availableMethods: undefined },
    { ...goodSupport(), isolationTier: undefined },
    { ...goodSupport(), isolationTier: 'appcontainer-dacl' },
    { ...goodSupport(), isolationTier: 'appcontainer-bfs' },
  ]) {
    assert.throws(() => assertPlatformSupport(support), BaseContainerGuardError)
  }
})

test('rejects any ProcessContainer entry that is not BaseContainer or lacks loopback allow', () => {
  for (const backends of [
    undefined,
    [],
    [{ backend: 'isolation_session', tier: 'base-container', capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: undefined, capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: 'appcontainer-bfs', capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: 'appcontainer-dacl', capabilities: [HOST_LOOPBACK_CAPABILITY] }],
    [{ backend: 'processcontainer', tier: 'base-container' }],
    [{ backend: 'processcontainer', tier: 'base-container', capabilities: [] }],
    [{ backend: 'processcontainer', tier: 'base-container', capabilities: ['filesystemDeniedPaths'] }],
  ]) {
    assert.throws(() => assertAvailableBackends(backends), BaseContainerGuardError)
  }
})

test('accepts a concrete request probe only with BaseContainer facts', () => {
  assert.doesNotThrow(() => assertRequestProbe(goodProbe()))
  assert.doesNotThrow(() => assertRequestProbe({ ...goodProbe(), error: null, warnings: ['informational'] }))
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
  ]
  for (const probe of invalid) {
    assert.throws(() => assertRequestProbe(probe), BaseContainerGuardError)
  }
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
  assert.throws(() => preflightBaseContainerHost({}, 'win32'), BaseContainerGuardError)
})

test('request probe wraps thrown SDK errors and enforces T1 facts', () => {
  assert.doesNotThrow(() => probeBaseContainerRequest({ probe: goodProbe }, {}))
  assert.throws(() => probeBaseContainerRequest({}, {}), BaseContainerGuardError)
  assert.throws(() => probeBaseContainerRequest({
    probe() {
      throw new Error('probe rejected request')
    },
  }, {}), /probe rejected request/)
  assert.throws(() => probeBaseContainerRequest({
    probe: () => ({ ...goodProbe(), tier: 'appcontainer-bfs' }),
  }, {}), BaseContainerGuardError)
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
