/**
 * Framing for the in-container DSH control bridge.
 *
 * MXC exposes only three standard streams, while the DSH control mode needs
 * four unidirectional byte paths: DSH -> target control, target -> DSH
 * control, target stdout, and target stderr. The bridge reserves its stdin for
 * raw DSH -> target control bytes and its stdout for raw target stdout bytes.
 * Target stderr and target -> DSH control bytes share the bridge's stderr as
 * length-prefixed frames. The 4-byte magic lets the runner distinguish a
 * crashed bridge's raw diagnostics from framed protocol data and forward the
 * diagnostics instead of misinterpreting them as a huge length.
 *
 * Frame layout (big-endian): magic "MXC1" (4 bytes) | type (1 byte) |
 * payload length (4 bytes) | payload.
 */
export const CONTROL_FRAME_MAGIC = Buffer.from('MXC1', 'ascii')
export const CONTROL_FRAME_HEADER_BYTES = 9
export const CONTROL_FRAME_CONTROL = 1
export const CONTROL_FRAME_STDERR = 2

/**
 * Upper bound for one frame payload. The bridge emits one frame per pipe read
 * chunk (far below this), while the runner's decoder still guards against a
 * corrupt header causing an unbounded allocation.
 */
export const MAX_CONTROL_FRAME_BYTES = 16 * 1024 * 1024

/**
 * Encode one control-bridge frame.
 *
 * @param {number} type - CONTROL_FRAME_CONTROL or CONTROL_FRAME_STDERR.
 * @param {Buffer | Uint8Array | string} payload
 * @returns {Buffer}
 */
export function encodeControlFrame(type, payload) {
  if (type !== CONTROL_FRAME_CONTROL && type !== CONTROL_FRAME_STDERR) {
    throw new Error(`unsupported control frame type ${type}`)
  }
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  if (data.length > MAX_CONTROL_FRAME_BYTES) {
    throw new Error(`control frame payload is too large (${data.length} bytes)`)
  }
  const frame = Buffer.allocUnsafe(CONTROL_FRAME_HEADER_BYTES + data.length)
  CONTROL_FRAME_MAGIC.copy(frame, 0)
  frame[4] = type
  frame.writeUInt32BE(data.length, 5)
  data.copy(frame, CONTROL_FRAME_HEADER_BYTES)
  return frame
}

/**
 * Incremental decoder for frames on the bridge's stderr stream.
 *
 * Events are `{ kind: 'control', data }`, `{ kind: 'stderr', data }`, or
 * `{ kind: 'raw', data }`. Raw events represent bytes outside the framing
 * protocol, such as a Node crash trace written by a bridge that died before it
 * could frame a diagnostic. Once raw data is seen the decoder stops parsing so
 * that arbitrary bytes are never mistaken for protocol frames.
 */
export class ControlFrameDecoder {
  constructor() {
    this.buffer = Buffer.alloc(0)
    this.raw = false
  }

  /**
   * @param {Buffer | Uint8Array} chunk
   * @returns {Array<{kind: 'control' | 'stderr' | 'raw', data: Buffer}>}
   */
  push(chunk) {
    if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk)
    if (this.raw) return [{ kind: 'raw', data: Buffer.from(chunk) }]

    const events = []
    let buffer = this.buffer.length === 0
      ? Buffer.from(chunk)
      : Buffer.concat([this.buffer, chunk])

    while (buffer.length >= CONTROL_FRAME_HEADER_BYTES) {
      if (!buffer.subarray(0, 4).equals(CONTROL_FRAME_MAGIC)) {
        events.push({ kind: 'raw', data: Buffer.from(buffer) })
        buffer = Buffer.alloc(0)
        this.raw = true
        break
      }
      const type = buffer[4]
      const length = buffer.readUInt32BE(5)
      if (
        (type !== CONTROL_FRAME_CONTROL && type !== CONTROL_FRAME_STDERR)
        || length > MAX_CONTROL_FRAME_BYTES
      ) {
        events.push({ kind: 'raw', data: Buffer.from(buffer) })
        buffer = Buffer.alloc(0)
        this.raw = true
        break
      }
      if (buffer.length < CONTROL_FRAME_HEADER_BYTES + length) break
      const data = Buffer.from(
        buffer.subarray(
          CONTROL_FRAME_HEADER_BYTES,
          CONTROL_FRAME_HEADER_BYTES + length,
        ),
      )
      events.push({
        kind: type === CONTROL_FRAME_CONTROL ? 'control' : 'stderr',
        data,
      })
      buffer = buffer.subarray(CONTROL_FRAME_HEADER_BYTES + length)
    }
    this.buffer = buffer
    return events
  }

  /**
   * Flush an incomplete trailing frame or raw diagnostics at stream end.
   *
   * @returns {Array<{kind: 'raw', data: Buffer}>}
   */
  flush() {
    if (this.raw || this.buffer.length === 0) {
      this.buffer = Buffer.alloc(0)
      return []
    }
    const data = Buffer.from(this.buffer)
    this.buffer = Buffer.alloc(0)
    return [{ kind: 'raw', data }]
  }
}
