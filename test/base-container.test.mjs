import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BaseContainerGuardError,
  REQUIRED_UI_CAPABILITIES,
  assertRequestProbe,
  preflightBaseContainerHost,
  probeBaseContainerRequest,
} from '../src/base-container.js'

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

test('accepts a concrete request probe only with BaseContainer facts', () => {
  assert.doesNotThrow(() => assertRequestProbe(goodProbe()))
  // Warnings are diagnostics for optional capabilities (currently identity-less
  // loopback proxy query failures), not T1 tier facts; explicit facts decide.
  assert.doesNotThrow(() => assertRequestProbe({
    ...goodProbe(),
    error: null,
    warnings: ['failed to query identity-less loopback proxy support: unavailable'],
  }))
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

test('host preflight is Windows-only, uses the injected probe, and wraps CLI failures', () => {
  let calls = 0
  assert.throws(() => preflightBaseContainerHost('linux'), /only available on Windows/u)
  assert.equal(calls, 0)
  assert.doesNotThrow(() => preflightBaseContainerHost('win32', () => {
    calls += 1
    return goodProbe()
  }))
  assert.equal(calls, 1)
  assert.throws(() => preflightBaseContainerHost('win32', () => {
    throw new Error('fake host probe exploded')
  }), /MXC host probe failed: fake host probe exploded/u)
  assert.throws(() => preflightBaseContainerHost('win32', () => ({
    ...goodProbe(),
    error: { code: 'E_HOST', message: 'fake host is unsupported' },
  })), /MXC host probe reported an error: E_HOST: fake host is unsupported/u)
  assert.throws(() => preflightBaseContainerHost('win32', () => ({
    ...goodProbe(),
    tier: 'appcontainer-bfs',
  })), /MXC host probe resolved tier/u)
})

test('request probe receives the exact config and wraps CLI failures', () => {
  const config = { version: '1.0.0', containerId: 'x' }
  let seen
  assert.doesNotThrow(() => probeBaseContainerRequest(config, value => {
    seen = value
    return goodProbe()
  }))
  assert.equal(seen, config)
  assert.throws(() => probeBaseContainerRequest(config, () => {
    throw new Error('fake probe exploded\nsecond line')
  }), /MXC request probe failed: fake probe exploded second line/u)
  assert.throws(() => probeBaseContainerRequest(config, () => ({
    ...goodProbe(),
    tier: 'appcontainer-bfs',
  })), BaseContainerGuardError)
})

test('guard errors are single-line', () => {
  for (const invoke of [
    () => assertRequestProbe({ ...goodProbe(), tier: 'x\ny' }),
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
