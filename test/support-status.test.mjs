import assert from 'node:assert/strict'
import test from 'node:test'
import { REQUIRED_UI_CAPABILITIES } from '../src/base-container.js'
import { createSupportStatusRoute } from '../src/settings-route.js'
import {
  buildSupportStatus,
  OPTIONAL_BASE_CONTAINER_FIELDS,
  probeSupportStatus,
  probeSupportStatusAsync,
  SUPPORT_STATUS_PATH,
} from '../src/support-status.js'

const uiCapabilities = () => Object.fromEntries(REQUIRED_UI_CAPABILITIES.map(key => [key, true]))

const goodProbe = () => ({
  tier: 'base-container',
  needsDaclAugmentation: false,
  warnings: [],
  probes: {
    baseContainerApiPresent: true,
    nativeCaptureAvailable: true,
    guardedCaptureAvailable: false,
    bfscfgPresent: false,
    bfsCompiledIn: false,
    baseContainerSupportsDenyPaths: true,
    baseContainerSupportsEnumeratePaths: true,
    baseContainerSupportsIngressHostLoopbackAllow: true,
    baseContainerSupportsIdentitylessLoopbackProxy: true,
    isolationSessionAvailable: false,
    hyperlightAvailable: true,
    uiCapabilities: uiCapabilities(),
  },
})

const fixedNow = () => new Date('2026-12-30T00:00:00.000Z')

test('filters support facts to ProcessContainer and BaseContainer fields', () => {
  const status = buildSupportStatus(goodProbe(), { now: fixedNow })
  assert.equal(status.status, 'supported')
  assert.equal(status.checkedAt, '2026-12-30T00:00:00.000Z')
  assert.deepEqual(status.checks, {
    tier: true,
    daclAugmentation: true,
    baseContainerApi: true,
    hostLoopbackIngress: true,
    uiCapabilities: true,
  })
  assert.equal(status.facts.tier, 'base-container')
  assert.equal(status.facts.needsDaclAugmentation, false)
  assert.equal(status.facts.baseContainerApiPresent, true)
  assert.deepEqual(status.facts.uiCapabilities, uiCapabilities())
  assert.deepEqual(OPTIONAL_BASE_CONTAINER_FIELDS, [
    'nativeCaptureAvailable',
    'baseContainerSupportsDenyPaths',
    'baseContainerSupportsEnumeratePaths',
    'baseContainerSupportsIdentitylessLoopbackProxy',
  ])
  for (const excluded of [
    'guardedCaptureAvailable',
    'bfscfgPresent',
    'bfsCompiledIn',
    'isolationSessionAvailable',
    'hyperlightAvailable',
  ]) {
    assert.equal(Object.hasOwn(status.facts, excluded), false, excluded + ' must not be sent to the settings page')
    assert.equal(JSON.stringify(status).includes(excluded), false, excluded + ' must not appear in the response')
  }
})

test('reports unsupported when any required T1 or UI fact is absent', () => {
  const cases = [
    ['tier', probe => { probe.tier = 'appcontainer-bfs' }],
    ['dacl', probe => { probe.needsDaclAugmentation = true }],
    ['baseContainerApi', probe => { probe.probes.baseContainerApiPresent = false }],
    ['hostLoopbackIngress', probe => { probe.probes.baseContainerSupportsIngressHostLoopbackAllow = false }],
    ['uiCapabilities', probe => { probe.probes.uiCapabilities.canBlockClipboardRead = false }],
    ['missing api fact', probe => { delete probe.probes.baseContainerApiPresent }],
    ['missing probes', probe => { delete probe.probes }],
    ['missing UI fact', probe => { delete probe.probes.uiCapabilities.canBlockDisplaySettingsChanges }],
  ]
  for (const [label, mutate] of cases) {
    const probe = goodProbe()
    mutate(probe)
    const status = buildSupportStatus(probe, { now: fixedNow })
    assert.equal(status.status, 'unsupported', label)
    assert.equal(Object.values(status.checks).every(Boolean), false, label)
  }
})

test('keeps probe errors and optional warnings as data', () => {
  const probe = goodProbe()
  probe.error = 'PSEC is unavailable\nsecond line'
  probe.warnings = ['identity-less loopback proxy query failed', 7]
  const status = buildSupportStatus(probe, { now: fixedNow })
  assert.equal(status.status, 'error')
  assert.equal(status.error, 'PSEC is unavailable second line')
  assert.deepEqual(status.warnings, ['identity-less loopback proxy query failed'])
  assert.equal(status.facts.baseContainerApiPresent, true)
})

test('turns an unavailable probe into an error status', () => {
  const status = probeSupportStatus(() => {
    throw new Error('cannot run wxc-exec.exe\nsecond line')
  }, { now: fixedNow })
  assert.equal(status.status, 'error')
  assert.equal(status.error, 'cannot run wxc-exec.exe second line')
  assert.equal(status.facts, undefined)
  assert.equal(Object.values(status.checks).every(Boolean), false)
})

test('turns an unavailable asynchronous probe into an error status', async () => {
  const status = await probeSupportStatusAsync(async () => {
    throw new Error('cannot run wxc-exec.exe\nsecond line')
  }, { now: fixedNow })
  assert.equal(status.status, 'error')
  assert.equal(status.error, 'cannot run wxc-exec.exe second line')
  assert.equal(status.facts, undefined)
  assert.equal(Object.values(status.checks).every(Boolean), false)
})

test('serves the filtered status as a no-store JSON GET route', async () => {
  const route = createSupportStatusRoute(() => ({ status: 'supported', facts: { tier: 'base-container' } }))
  assert.equal(route.path, SUPPORT_STATUS_PATH)
  assert.equal(route.path, '/api/sandbox-mxc/support-status')
  assert.deepEqual(route.methods, ['GET'])
  assert.equal(route.requestBody, 'buffered')
  const response = await route.fetch()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { status: 'supported', facts: { tier: 'base-container' } })
})

test('awaits an asynchronous status reader before answering the route', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const route = createSupportStatusRoute(async () => {
    await gate
    return { status: 'supported', facts: { tier: 'base-container' } }
  })
  let settled = false
  let response
  const pending = route.fetch().then(value => {
    settled = true
    response = value
    return value
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false, 'the route must await its status reader')
  release()
  await pending
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: 'supported', facts: { tier: 'base-container' } })
})
