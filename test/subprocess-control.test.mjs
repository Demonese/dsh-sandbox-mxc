import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  SUBPROCESS_CONTROL_BRIDGE_PATH,
  SUBPROCESS_CONTROL_ENV,
  SUBPROCESS_CONTROL_FD,
  SUBPROCESS_CONTROL_MARKER,
  buildControlBridgeArgv,
  isSubprocessControlRequested,
} from '../src/subprocess-control.js'

test('identifies DSH subprocess control requests from the marker environment', () => {
  assert.equal(SUBPROCESS_CONTROL_ENV, 'DSH_SUBPROCESS_CONTROL')
  assert.equal(SUBPROCESS_CONTROL_MARKER, 'pipe')
  assert.equal(SUBPROCESS_CONTROL_FD, 7)
  assert.equal(isSubprocessControlRequested({ DSH_SUBPROCESS_CONTROL: 'pipe' }), true)
  assert.equal(isSubprocessControlRequested({ DSH_SUBPROCESS_CONTROL: 'PIPE' }), false)
  assert.equal(isSubprocessControlRequested({ DSH_SUBPROCESS_CONTROL: '' }), false)
  assert.equal(isSubprocessControlRequested({}), false)

  const previous = process.env[SUBPROCESS_CONTROL_ENV]
  try {
    delete process.env[SUBPROCESS_CONTROL_ENV]
    assert.equal(isSubprocessControlRequested(), false)
    process.env[SUBPROCESS_CONTROL_ENV] = 'pipe'
    assert.equal(isSubprocessControlRequested(), true)
  } finally {
    if (previous === undefined) delete process.env[SUBPROCESS_CONTROL_ENV]
    else process.env[SUBPROCESS_CONTROL_ENV] = previous
  }
})

test('resolves the shipped bridge script and preserves caller argv after --', () => {
  assert.equal(
    SUBPROCESS_CONTROL_BRIDGE_PATH,
    fileURLToPath(new URL('../src/control-bridge.js', import.meta.url)),
  )
  const argv = [
    'C:\\Program Files\\nodejs\\node.exe',
    '--max-old-space-size=256',
    'C:\\work dir\\worker.js',
    '--flag',
    'value with "quotes" and \\slashes\\',
    '',
  ]
  assert.deepEqual(
    buildControlBridgeArgv(argv, {
      nodeExecutable: 'C:\\Program Files\\nodejs\\node.exe',
      bridgePath: 'C:\\plugin dir\\control-bridge.js',
    }),
    ['C:\\Program Files\\nodejs\\node.exe', 'C:\\plugin dir\\control-bridge.js', '--', ...argv],
  )
})

test('defaults the control bridge to the running Node executable and shipped bridge', () => {
  assert.deepEqual(buildControlBridgeArgv(['pwsh.exe', '-NoProfile']), [
    process.execPath,
    SUBPROCESS_CONTROL_BRIDGE_PATH,
    '--',
    'pwsh.exe',
    '-NoProfile',
  ])
})

test('rejects malformed control bridge inputs', () => {
  assert.throws(() => buildControlBridgeArgv([]), /caller argv/u)
  assert.throws(() => buildControlBridgeArgv(null), /caller argv/u)
  assert.throws(() => buildControlBridgeArgv(['node'], { nodeExecutable: '' }), /valid Node executable/u)
  assert.throws(() => buildControlBridgeArgv(['node'], { nodeExecutable: 'bad\0node' }), /valid Node executable/u)
  assert.throws(() => buildControlBridgeArgv(['node'], { nodeExecutable: 42 }), /valid Node executable/u)
  assert.throws(() => buildControlBridgeArgv(['node'], { bridgePath: '' }), /valid bridge script/u)
  assert.throws(() => buildControlBridgeArgv(['node'], { bridgePath: 'bad\0bridge' }), /valid bridge script/u)
  assert.throws(() => buildControlBridgeArgv(['node'], { bridgePath: null }), /valid bridge script/u)
})
