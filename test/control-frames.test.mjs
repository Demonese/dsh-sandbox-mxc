import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CONTROL_FRAME_CONTROL,
  CONTROL_FRAME_HEADER_BYTES,
  CONTROL_FRAME_MAGIC,
  CONTROL_FRAME_STDERR,
  ControlFrameDecoder,
  MAX_CONTROL_FRAME_BYTES,
  encodeControlFrame,
} from '../src/control-frames.js'

test('encodes bridge frames with magic, type, big-endian length, and payload', () => {
  const frame = encodeControlFrame(CONTROL_FRAME_CONTROL, 'hello')
  assert.equal(frame.subarray(0, 4).toString('ascii'), 'MXC1')
  assert.equal(frame[4], CONTROL_FRAME_CONTROL)
  assert.equal(frame.readUInt32BE(5), 5)
  assert.equal(frame.subarray(CONTROL_FRAME_HEADER_BYTES).toString('utf8'), 'hello')
  assert.equal(frame.length, CONTROL_FRAME_HEADER_BYTES + 5)
  assert.deepEqual(CONTROL_FRAME_MAGIC, Buffer.from('MXC1', 'ascii'))
})

test('decodes frames split across chunks and multiple frames in one chunk', () => {
  const decoder = new ControlFrameDecoder()
  const first = encodeControlFrame(CONTROL_FRAME_CONTROL, Buffer.from('first'))
  const second = encodeControlFrame(CONTROL_FRAME_STDERR, Buffer.from('second'))
  const wire = Buffer.concat([first, second])

  assert.deepEqual(decoder.push(wire.subarray(0, 3)), [])
  assert.deepEqual(decoder.push(wire.subarray(3, 12)), [])
  assert.deepEqual(decoder.push(wire.subarray(12, 14)), [
    { kind: 'control', data: Buffer.from('first') },
  ])
  assert.deepEqual(decoder.push(wire.subarray(14)), [
    { kind: 'stderr', data: Buffer.from('second') },
  ])
  assert.deepEqual(decoder.flush(), [])
})

test('decodes empty payloads and zero-length frames', () => {
  const decoder = new ControlFrameDecoder()
  assert.deepEqual(decoder.push(encodeControlFrame(CONTROL_FRAME_CONTROL, Buffer.alloc(0))), [
    { kind: 'control', data: Buffer.alloc(0) },
  ])
  assert.deepEqual(decoder.push(encodeControlFrame(CONTROL_FRAME_STDERR, '')), [
    { kind: 'stderr', data: Buffer.alloc(0) },
  ])
})

test('falls back to raw diagnostics after malformed or incomplete framing', () => {
  const decoder = new ControlFrameDecoder()
  const garbage = Buffer.from('bridge crashed before framing')
  assert.deepEqual(decoder.push(garbage), [{ kind: 'raw', data: garbage }])
  assert.deepEqual(decoder.push(Buffer.from('still raw')), [{ kind: 'raw', data: Buffer.from('still raw') }])
  assert.deepEqual(decoder.flush(), [])
  assert.equal(decoder.raw, true)

  const invalidHeader = Buffer.alloc(CONTROL_FRAME_HEADER_BYTES)
  CONTROL_FRAME_MAGIC.copy(invalidHeader, 0)
  invalidHeader[4] = 9
  invalidHeader.writeUInt32BE(1, 5)
  const invalidType = new ControlFrameDecoder()
  assert.deepEqual(invalidType.push(invalidHeader), [{ kind: 'raw', data: invalidHeader }])

  const oversizedHeader = Buffer.alloc(CONTROL_FRAME_HEADER_BYTES)
  CONTROL_FRAME_MAGIC.copy(oversizedHeader, 0)
  oversizedHeader[4] = CONTROL_FRAME_STDERR
  oversizedHeader.writeUInt32BE(MAX_CONTROL_FRAME_BYTES + 1, 5)
  const oversized = new ControlFrameDecoder()
  assert.deepEqual(oversized.push(oversizedHeader), [{ kind: 'raw', data: oversizedHeader }])

  const partial = encodeControlFrame(CONTROL_FRAME_STDERR, 'truncated').subarray(0, 12)
  const truncated = new ControlFrameDecoder()
  assert.deepEqual(truncated.push(partial), [])
  assert.deepEqual(truncated.flush(), [{ kind: 'raw', data: Buffer.from(partial) }])
  assert.deepEqual(truncated.flush(), [])
})

test('rejects unsupported frame types and oversized encoder payloads', () => {
  assert.throws(() => encodeControlFrame(0, 'x'), /unsupported control frame type/u)
  assert.throws(() => encodeControlFrame('2', 'x'), /unsupported control frame type/u)
  assert.throws(
    () => encodeControlFrame(CONTROL_FRAME_CONTROL, Buffer.alloc(MAX_CONTROL_FRAME_BYTES + 1)),
    /control frame payload is too large/u,
  )
})
