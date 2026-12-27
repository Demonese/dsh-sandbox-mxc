import assert from 'node:assert/strict'
import { Readable, Writable } from 'node:stream'
import test from 'node:test'
import {
  classifyWxcDispatchFailure,
  createWxcStderrLineTracker,
  createWxcStderrTap,
  parseWxcDispatchFailure,
  relayWxcStderr,
} from '../src/wxc-failure.js'

const envelope = JSON.stringify({
  error: { code: 'backend_error', message: 'CreateProcessW failed' },
})

test('tracks the final non-empty stderr line across chunks and blank lines', () => {
  const tracker = createWxcStderrLineTracker()
  tracker.push('first line\n')
  tracker.push(envelope.slice(0, 17))
  tracker.push(`${envelope.slice(17)}\r\n\r\n`)
  tracker.end()
  assert.equal(tracker.finalLine(), envelope)
})

test('tracks an unterminated final line and ignores over-long lines', () => {
  const unterminated = createWxcStderrLineTracker()
  unterminated.push(envelope)
  unterminated.end()
  assert.equal(unterminated.finalLine(), envelope)

  const overflowThenEnvelope = createWxcStderrLineTracker(128)
  overflowThenEnvelope.push(`${'x'.repeat(129)}\n`)
  overflowThenEnvelope.push(`${envelope}\n`)
  overflowThenEnvelope.end()
  assert.equal(overflowThenEnvelope.finalLine(), envelope)

  const onlyOverflow = createWxcStderrLineTracker(8)
  onlyOverflow.push('0123456789')
  onlyOverflow.end()
  assert.equal(onlyOverflow.finalLine(), undefined)
})

test('does not reuse an earlier envelope after an over-long final line', () => {
  for (const ending of ['', '\n']) {
    const tracker = createWxcStderrLineTracker(128)
    tracker.push(`${envelope}\n`)
    tracker.push(`${'y'.repeat(129)}${ending}`)
    tracker.end()
    assert.equal(tracker.finalLine(), undefined, `over-long line ending ${JSON.stringify(ending)}`)
    assert.equal(classifyWxcDispatchFailure(1, tracker.finalLine()), undefined)
  }

  const whitespaceOnlyOverflow = createWxcStderrLineTracker(128)
  whitespaceOnlyOverflow.push(`${envelope}\n`)
  whitespaceOnlyOverflow.push(`${' '.repeat(129)}\n`)
  whitespaceOnlyOverflow.end()
  assert.equal(whitespaceOnlyOverflow.finalLine(), envelope)
})

test('parses a complete MXC error envelope and rejects other lines', () => {
  assert.deepEqual(parseWxcDispatchFailure(` ${envelope} `), {
    code: 'backend_error',
    message: 'CreateProcessW failed',
  })
  assert.deepEqual(
    parseWxcDispatchFailure(JSON.stringify({
      error: {
        code: 'policy_validation',
        message: 'refused',
        extended_error: 'detail',
      },
    })),
    { code: 'policy_validation', message: 'refused' },
  )
  for (const value of [
    undefined,
    '',
    'plain text',
    '{"error":{"code":"ENOENT","message":"not MXC"}}',
    '{"error":{"code":"backend_error"}}',
    '{"error":{"code":"backend_error","message":1}}',
    '{"error":{"code":"backend_error","message":"x"},"result":{}}',
    '{"error":"backend_error"}',
    '{"warning":{"message":"warn"}}',
    `${envelope} trailing`,
  ]) {
    assert.equal(parseWxcDispatchFailure(value), undefined, String(value))
  }
})

test('classifies only CLI error exits whose final line is an envelope', () => {
  assert.equal(classifyWxcDispatchFailure(0, envelope), undefined)
  assert.equal(classifyWxcDispatchFailure(null, envelope), undefined)
  assert.deepEqual(classifyWxcDispatchFailure(4294967295, envelope), {
    code: 'backend_error',
    message: 'CreateProcessW failed',
  })
  assert.deepEqual(classifyWxcDispatchFailure(1, envelope), {
    code: 'backend_error',
    message: 'CreateProcessW failed',
  })
  assert.equal(classifyWxcDispatchFailure(7, 'plain text'), undefined)
  assert.equal(classifyWxcDispatchFailure(7, envelope), undefined)
  assert.equal(classifyWxcDispatchFailure(3221225794, envelope), undefined)
})

test('taps control-mode stderr without changing bytes', async () => {
  const source = Readable.from([
    Buffer.from('frame-bytes'),
    Buffer.from(`\n${envelope}\n`),
  ])
  const tap = createWxcStderrTap()
  source.pipe(tap.stream)
  const chunks = []
  for await (const chunk of tap.stream) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString('utf8'), `frame-bytes\n${envelope}\n`)
  assert.equal(tap.finalLine(), envelope)
})

test('relays normal-mode stderr verbatim and tracks its final line', async () => {
  const source = Readable.from([
    Buffer.from('diagnostic\n'),
    Buffer.from(`${envelope}\n`),
  ])
  const chunks = []
  const target = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk)
      callback()
    },
  })
  const relay = relayWxcStderr(source, target)
  await relay.done
  assert.equal(Buffer.concat(chunks).toString('utf8'), `diagnostic\n${envelope}\n`)
  assert.equal(relay.finalLine(), envelope)
})
