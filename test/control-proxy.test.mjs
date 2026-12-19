import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  CONTROL_FRAME_CONTROL,
  CONTROL_FRAME_STDERR,
  encodeControlFrame,
} from '../src/control-frames.js'
import { runBridgedWorkload } from '../src/control-proxy.js'

class FakeControlSocket extends EventEmitter {
  constructor() {
    super()
    this.chunks = []
    this.destroyed = false
    this.writableEnded = false
    this.writableFinished = false
    this.paused = false
    this.stalled = false
    this.throwOnWrite = false
  }

  write(chunk) {
    if (this.throwOnWrite) throw new Error('control write failed')
    this.chunks.push(Buffer.from(chunk))
    if (this.stalled) {
      this.stalled = false
      return false
    }
    return true
  }

  end() {
    this.writableEnded = true
    this.writableFinished = true
    this.emit('finish')
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.emit('close')
  }

  pause() {
    this.paused = true
  }

  resume() {
    this.paused = false
  }

  send(chunk) {
    this.emit('data', Buffer.from(chunk))
  }

  endReadable() {
    this.emit('end')
  }

  text() {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

class FakeInput extends EventEmitter {
  constructor() {
    super()
    this.chunks = []
    this.destroyed = false
    this.writableEnded = false
    this.stalled = false
    this.throwOnWrite = false
  }

  write(chunk) {
    if (this.throwOnWrite) throw new Error('control input write failed')
    this.chunks.push(Buffer.from(chunk))
    if (this.stalled) {
      this.stalled = false
      return false
    }
    return true
  }

  end() {
    this.writableEnded = true
  }

  drain() {
    this.emit('drain')
  }

  text() {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

class FakeSource extends EventEmitter {
  constructor() {
    super()
    this.queue = []
    this.paused = false
    this.ended = false
    this.endPending = false
  }

  push(chunk) {
    if (this.ended) return
    if (this.paused) this.queue.push(Buffer.from(chunk))
    else this.emit('data', Buffer.from(chunk))
  }

  end() {
    if (this.ended) return
    if (this.paused) {
      this.endPending = true
      return
    }
    this.finishEnd()
  }

  finishEnd() {
    this.ended = true
    this.emit('end')
    this.emit('close')
  }

  pause() {
    this.paused = true
  }

  resume() {
    if (!this.paused) return
    this.paused = false
    for (const chunk of this.queue.splice(0)) this.emit('data', chunk)
    if (this.endPending) {
      this.endPending = false
      this.finishEnd()
    }
  }

  error(error) {
    this.emit('error', error)
  }
}

class FakeSink extends EventEmitter {
  constructor() {
    super()
    this.chunks = []
    this.stalled = false
    this.throwOnWrite = false
  }

  write(chunk) {
    if (this.throwOnWrite) throw new Error('sink write failed')
    this.chunks.push(Buffer.from(chunk))
    if (this.stalled) {
      this.stalled = false
      return false
    }
    return true
  }

  drain() {
    this.emit('drain')
  }

  text() {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

function makeHandle({ input, output, errors, killThrows = false } = {}) {
  let resolveWait
  let rejectWait
  const waitPromise = new Promise((resolve, reject) => {
    resolveWait = resolve
    rejectWait = reject
  })
  const handle = {
    standardInput: input ?? new FakeInput(),
    standardOutput: output ?? new FakeSource(),
    standardError: errors === undefined ? new FakeSource() : errors,
    killed: 0,
    kill() {
      handle.killed += 1
      if (killThrows) throw new Error('kill failed')
    },
    wait: () => waitPromise,
    resolveWait,
    rejectWait,
  }
  return handle
}

function flush() {
  return new Promise(resolve => setImmediate(resolve))
}

function setup(options = {}) {
  const input = options.input ?? new FakeInput()
  const output = options.output ?? new FakeSource()
  const errors = options.errors === undefined ? new FakeSource() : options.errors
  const stdout = options.stdout ?? new FakeSink()
  const stderr = options.stderr ?? new FakeSink()
  const control = options.control ?? new FakeControlSocket()
  const handle = makeHandle({
    input,
    output,
    errors,
    killThrows: options.killThrows ?? false,
  })
  return { input, output, errors, stdout, stderr, control, handle }
}

test('relays raw stdout, framed stderr/control, and DSH input, then closes the control socket', async () => {
  const { input, output, errors, stdout, stderr, control, handle } = setup()
  const running = runBridgedWorkload({
    handle,
    controlSocket: control,
    stdout,
    stderr,
  })
  await flush()

  output.push('target stdout\n')
  errors.push(encodeControlFrame(CONTROL_FRAME_CONTROL, 'reply-1'))
  errors.push(encodeControlFrame(CONTROL_FRAME_STDERR, 'target stderr\n'))
  control.send('dsh-input')
  await flush()

  assert.equal(stdout.text(), 'target stdout\n')
  assert.equal(stderr.text(), 'target stderr\n')
  assert.equal(control.text(), 'reply-1')
  assert.equal(input.text(), 'dsh-input')

  control.endReadable()
  assert.equal(input.writableEnded, true)
  output.end()
  errors.end()
  handle.resolveWait({ exitCode: 0 })
  assert.deepEqual(await running, { exitCode: 0 })
  assert.equal(control.writableEnded, true)
  assert.equal(control.destroyed, true)
})

test('rejects when MXC does not expose all bridge stdio pipes', async () => {
  const control = new FakeControlSocket()
  const handle = makeHandle({ errors: null })
  await assert.rejects(
    runBridgedWorkload({
      handle,
      controlSocket: control,
      stdout: new FakeSink(),
      stderr: new FakeSink(),
    }),
    /stdio pipes required for the DSH subprocess control channel/u,
  )
  assert.equal(control.destroyed, true)
})

test('propagates workload wait failures after releasing the control socket', async () => {
  const { control, handle } = setup()
  const running = runBridgedWorkload({
    handle,
    controlSocket: control,
    stdout: new FakeSink(),
    stderr: new FakeSink(),
  })
  await flush()
  handle.rejectWait(new Error('wait exploded'))
  await assert.rejects(running, /wait exploded/u)
  assert.equal(control.destroyed, true)
})

test('applies backpressure in both directions and resumes on drain', async () => {
  const input = new FakeInput()
  input.stalled = true
  const stdout = new FakeSink()
  stdout.stalled = true
  const stderr = new FakeSink()
  stderr.stalled = true
  const { output, errors, control, handle } = setup({ input, stdout, stderr })
  const running = runBridgedWorkload({
    handle,
    controlSocket: control,
    stdout,
    stderr,
  })
  await flush()

  control.send('input-1')
  assert.equal(input.text(), 'input-1')
  assert.equal(control.paused, true, 'DSH input must pause when bridge stdin is full')
  input.drain()
  assert.equal(control.paused, false, 'DSH input must resume after bridge stdin drains')

  output.push('output-1')
  assert.equal(output.paused, true, 'bridge stdout must pause when DSH stdout is full')
  output.push('output-2')
  stdout.drain()
  assert.equal(output.paused, false, 'bridge stdout must resume after DSH stdout drains')
  assert.equal(stdout.text(), 'output-1output-2')

  errors.push(encodeControlFrame(CONTROL_FRAME_STDERR, 'stderr-1'))
  assert.equal(errors.paused, true, 'bridge stderr must pause when DSH stderr is full')
  stderr.drain()
  assert.equal(errors.paused, false, 'bridge stderr must resume after DSH stderr drains')

  control.stalled = true
  errors.push(encodeControlFrame(CONTROL_FRAME_CONTROL, 'reply-1'))
  assert.equal(errors.paused, true, 'bridge stderr must pause when DSH control is full')
  control.emit('drain')
  assert.equal(errors.paused, false, 'bridge stderr must resume after DSH control drains')

  output.end()
  errors.end()
  handle.resolveWait({ exitCode: 5 })
  assert.deepEqual(await running, { exitCode: 5 })
  assert.equal(control.text(), 'reply-1')
  assert.equal(stderr.text(), 'stderr-1')
  assert.equal(control.destroyed, true)
})

test('force-resumes backpressured MXC streams so a target exit cannot deadlock', async () => {
  const stdout = new FakeSink()
  stdout.stalled = true
  const stderr = new FakeSink()
  stderr.stalled = true
  const { output, errors, control, handle } = setup({ stdout, stderr })
  const running = runBridgedWorkload({
    handle,
    controlSocket: control,
    stdout,
    stderr,
  })
  await flush()

  output.push('last stdout')
  errors.push(encodeControlFrame(CONTROL_FRAME_CONTROL, 'last control'))
  errors.push(encodeControlFrame(CONTROL_FRAME_STDERR, 'last stderr'))
  output.end()
  errors.end()
  assert.equal(output.paused, true)
  assert.equal(errors.paused, true)

  handle.resolveWait({ exitCode: 0 })
  assert.deepEqual(await running, { exitCode: 0 })
  assert.equal(stdout.text(), 'last stdout')
  assert.equal(stderr.text(), 'last stderr')
  assert.equal(control.text(), 'last control')
})

test('stops the workload on writer errors and reports unexpected pipe failures', async () => {
  const { input, output, errors, stdout, stderr, control, handle } = setup({ killThrows: true })
  const running = runBridgedWorkload({
    handle,
    controlSocket: control,
    stdout,
    stderr,
  })
  await flush()

  input.throwOnWrite = true
  control.send('bad-input')
  assert.match(stderr.text(), /control input failed: control input write failed/u)
  input.throwOnWrite = false

  input.emit('error', Object.assign(new Error('expected bridge close'), { code: 'EPIPE' }))
  input.emit('error', Object.assign(new Error('bridge stdin dead'), { code: 'EIO' }))
  assert.equal(
    stderr.text().match(/bridge stdin failed/gu)?.length,
    1,
    'unexpected bridge stdin failures must be reported once',
  )

  control.emit('error', Object.assign(new Error('control dead'), { code: 'EIO' }))
  assert.equal(input.writableEnded, true)
  assert.match(stderr.text(), /control socket failed: control dead/u)
  control.emit('error', Object.assign(new Error('expected close'), { code: 'EPIPE' }))
  assert.equal(
    stderr.text().match(/control socket failed/gu)?.length,
    1,
    'expected pipe closures must not be reported as proxy failures',
  )

  stdout.emit('error', new Error('DSH stdout closed'))
  assert.equal(handle.killed, 1, 'a closed output writer must stop the workload')

  output.end()
  errors.end()
  handle.resolveWait({ exitCode: 0 })
  await running
})

test('handles throwing output writers and control writes without escaping errors', async () => {
  const stdout = new FakeSink()
  const stderr = new FakeSink()
  const { output, errors, control, handle } = setup({ stdout, stderr })
  const running = runBridgedWorkload({
    handle,
    controlSocket: control,
    stdout,
    stderr,
  })
  await flush()

  stdout.throwOnWrite = true
  output.push('stdout')
  assert.equal(output.paused, true)
  stdout.throwOnWrite = false
  stdout.drain()
  assert.equal(output.paused, false)

  stderr.throwOnWrite = true
  errors.push(encodeControlFrame(CONTROL_FRAME_STDERR, 'stderr'))
  assert.equal(errors.paused, true)
  stderr.throwOnWrite = false
  stderr.drain()
  assert.equal(errors.paused, false)

  control.throwOnWrite = true
  errors.push(encodeControlFrame(CONTROL_FRAME_CONTROL, 'reply'))
  assert.equal(errors.paused, true)
  control.throwOnWrite = false
  control.emit('drain')
  assert.equal(errors.paused, false)

  output.end()
  errors.end()
  handle.resolveWait({ exitCode: 0 })
  await running
})
