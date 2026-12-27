import assert from 'node:assert/strict'
import test from 'node:test'
import { WXC_CONTRACT_VERSION, buildWxcConfig } from '../src/wxc-config.js'

const request = (overrides = {}) => ({
  containment: { type: 'processcontainer' },
  command: 'cmd.exe /c exit 0',
  workingDirectory: 'C:\\work',
  environment: {
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
    EMPTY: '',
    WITH_EQUALS: 'A=B=C',
  },
  inheritDefaultEnvironment: false,
  ui: { disable: false },
  network: {
    egress: { default: 'allow' },
    ingress: { default: 'allow', hostLoopback: 'allow' },
  },
  filesystem: {
    readwritePaths: ['C:\\work'],
    readonlyPaths: ['C:\\', 'C:\\Windows'],
    deniedPaths: [],
  },
  ...overrides,
})

test('builds the fixed one-shot contract accepted by wxc-exec', () => {
  const config = buildWxcConfig(request())
  assert.equal(config.version, WXC_CONTRACT_VERSION)
  assert.match(config.containerId, /^[0-9a-f]{32}$/u)
  assert.equal(config.containment, 'processcontainer')
  assert.deepEqual(config.lifecycle, { destroyOnExit: true, preservePolicy: false })
  assert.deepEqual(config.process, {
    commandLine: 'cmd.exe /c exit 0',
    timeout: 0,
    cwd: 'C:\\work',
    env: [
      'SystemRoot=C:\\Windows',
      'LOCALAPPDATA=C:\\Users\\tester\\AppData\\Local',
      'EMPTY=',
      'WITH_EQUALS=A=B=C',
    ],
  })
  assert.equal(Object.hasOwn(config.process, 'inheritDefaultEnv'), false,
    'false is the contract default and must stay omitted like the SDK adapter')
  assert.deepEqual(config.filesystem, {
    readwritePaths: ['C:\\work'],
    readonlyPaths: ['C:\\', 'C:\\Windows'],
    deniedPaths: [],
  })
  assert.deepEqual(config.network, {
    egress: { default: 'allow' },
    ingress: { default: 'allow', hostLoopback: 'allow' },
  })
  assert.deepEqual(config.ui, { disable: false, clipboard: 'none', injection: false })
  assert.deepEqual(config.processContainer, { leastPrivilege: false, capabilities: [] })
  assert.equal(Object.hasOwn(config, 'telemetry'), false)
  assert.equal(Object.hasOwn(config, 'runtimeConfig'), false)
})

test('creates a new container id per invocation and preserves timeout values', () => {
  const first = buildWxcConfig(request())
  const second = buildWxcConfig(request())
  assert.notEqual(first.containerId, second.containerId)
  assert.equal(buildWxcConfig(request({ timeoutMs: 2500 })).process.timeout, 2500)
})

test('rejects requests outside the fixed ProcessContainer subset', () => {
  const invalid = [
    request({ containment: { type: 'process' } }),
    request({ containment: { type: 'processcontainer', config: {} } }),
    request({ command: '' }),
    request({ workingDirectory: '' }),
    request({ inheritDefaultEnvironment: true }),
    request({ timeoutMs: -1 }),
    request({ environment: { BAD: 7 } }),
    request({ filesystem: { readwritePaths: 'C:\\work', readonlyPaths: [], deniedPaths: [] } }),
    request({ ui: { disable: false, allowInputInjection: 'yes' } }),
    request({ network: undefined }),
  ]
  for (const value of invalid) {
    assert.throws(() => buildWxcConfig(value), TypeError)
  }
})