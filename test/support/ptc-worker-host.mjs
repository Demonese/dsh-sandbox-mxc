/**
 * Test-only host for the real DSH PTC Node worker.
 *
 * The worker (`@deepseek-ai/dsh-ptc-runtime-node/process`) speaks
 * newline-delimited JSON over its inherited fd 7 control pipe: birpc queries
 * (`{ t: 'q', i, m, a }`), responses (`{ t: 's', i, r | e }`), and events
 * (queries without `i`). This module implements the small host side the tests
 * need (readiness, `run`, program logs, binding calls) so a real worker can be
 * driven without the DSH host process or a model key.
 *
 * The framing, the `ready` protocol version, and the flat pre-order value wire
 * mirror `createProcessRpc`, `runNodeMain`, and `encodePtcJsonWire` in the
 * installed runtime; a protocol change there must fail these tests.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { findDshInstall } from './dsh-runtime.mjs'

/** Bootstrap protocol version the installed worker announces through `ready`. */
export const PTC_PROTOCOL_VERSION = 6

/** `maxMessageBytes` the DSH host passes to a `node-script` worker by default. */
export const PTC_DEFAULT_MAX_MESSAGE_BYTES = 134217728

/** Heap flag the DSH host adds for a `node-script` worker launch. */
const PTC_HEAP_FLAG = '--max-old-space-size=512'

/** Package that ships the PTC worker entry. */
const PTC_WORKER_PACKAGE = '@deepseek-ai/dsh-ptc-runtime-node'

/**
 * Read one package manifest.
 *
 * @param {string} manifestPath - absolute path of a `package.json`.
 * @returns {Record<string, unknown> | undefined} the manifest, or undefined when unreadable.
 */
function readManifest(manifestPath) {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return manifest !== null && typeof manifest === 'object' ? manifest : undefined
  } catch {
    return undefined
  }
}

/**
 * Find the worker package that owns one resolved entry.
 *
 * @param {string} entry - absolute path of a file inside the worker package.
 * @returns {{ directory: string, version: string | undefined } | undefined} the package
 *   directory and version, or undefined when no manifest names the package.
 */
function findWorkerPackage(entry) {
  let directory = dirname(entry)
  for (;;) {
    const manifest = readManifest(join(directory, 'package.json'))
    if (manifest?.name === PTC_WORKER_PACKAGE) {
      return { directory, version: typeof manifest.version === 'string' ? manifest.version : undefined }
    }
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/**
 * Locate the built PTC worker entry that belongs to the installed DSH.
 *
 * The entry may sit next to the DSH package in a hoisted install (npx) instead
 * of below its own `node_modules`. Resolution walks up from the install, so it
 * can reach a worker of another DSH version; the worker package version must
 * equal the DSH version, because both versions speak the same protocol and run
 * the same fixture, and a mismatch would otherwise pass unnoticed.
 *
 * @returns {{ path: string | undefined, reason: string }} the worker entry, or
 *   the reason it cannot be used on this machine.
 */
export function resolvePtcWorkerEntry() {
  const install = findDshInstall()
  if (install === undefined) {
    return { path: undefined, reason: 'DSH installation is unavailable; set DSH_INSTALL_DIR' }
  }
  const installManifest = readManifest(join(install, 'package.json'))
  const installVersion = typeof installManifest?.version === 'string' ? installManifest.version : undefined
  const candidates = []
  const require = createRequire(join(install, 'package.json'))
  try {
    // Resolve through the package's exported worker entry. This also finds
    // hoisted installs such as npx's cache, where the package is not below
    // the DSH package's own node_modules.
    candidates.push(require.resolve(`${PTC_WORKER_PACKAGE}/process`))
  } catch {
    // Older or partial installs may lack the `./process` export; fall back
    // to the package manifest, which resolves the same hoisted or nested copy.
    try {
      const manifest = require.resolve(`${PTC_WORKER_PACKAGE}/package.json`)
      candidates.push(join(dirname(manifest), 'lib', 'process.js'))
    } catch {
      // The package may not be installed at all.
    }
  }
  candidates.push(join(install, 'node_modules', '@deepseek-ai', 'dsh-ptc-runtime-node', 'lib', 'process.js'))
  let mismatch
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const worker = findWorkerPackage(candidate)
    if (installVersion !== undefined && worker?.version === installVersion) {
      return { path: candidate, reason: 'DSH PTC worker found' }
    }
    mismatch ??= `DSH installation at ${install} is version ${installVersion ?? 'unknown'}, but the PTC worker resolved at ${candidate} is version ${worker?.version ?? 'unknown'}; set DSH_INSTALL_DIR to a complete installation`
  }
  if (mismatch !== undefined) return { path: undefined, reason: mismatch }
  return { path: undefined, reason: `DSH installation at ${install} has no dsh-ptc-runtime-node worker` }
}

/**
 * Build the argv the DSH host uses for a `node-script` worker launch.
 *
 * @param {string} workerPath - absolute path to the built worker entry.
 * @param {number} [maxMessageBytes] - control message limit passed to the worker.
 * @returns {string[]} `[node, heap flag, --experimental-vm-modules, worker, limit]`.
 */
export function buildPtcWorkerArgv(workerPath, maxMessageBytes = PTC_DEFAULT_MAX_MESSAGE_BYTES) {
  return [
    process.execPath,
    PTC_HEAP_FLAG,
    '--experimental-vm-modules',
    workerPath,
    String(maxMessageBytes),
  ]
}

/**
 * Flatten one lossless JSON value into the worker's pre-order wire tokens.
 *
 * @param {unknown} value - JSON value: null, boolean, number, string, array, or object.
 * @returns {unknown[]} primitives, `{ kind: 'array', length }`, and `{ kind: 'object', keys }`.
 */
export function encodePtcWire(value) {
  const wire = []
  const pending = [value]
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === null || typeof current === 'boolean' || typeof current === 'number' || typeof current === 'string') {
      wire.push(current)
    } else if (Array.isArray(current)) {
      wire.push({ kind: 'array', length: current.length })
      for (let index = current.length - 1; index >= 0; index -= 1) pending.push(current[index])
    } else if (typeof current === 'object') {
      const keys = Object.keys(current)
      wire.push({ kind: 'object', keys })
      for (let index = keys.length - 1; index >= 0; index -= 1) pending.push(current[keys[index]])
    } else {
      throw new Error(`cannot encode ${typeof current} as a PTC wire value`)
    }
  }
  return wire
}

/**
 * Rebuild one JSON value from the worker's pre-order wire tokens.
 *
 * @param {unknown} wire - token array produced by the worker.
 * @returns {unknown} the decoded JSON value.
 */
export function decodePtcWire(wire) {
  if (!Array.isArray(wire) || wire.length === 0) {
    throw new Error('PTC wire value must be a nonempty token array')
  }
  let index = 0
  const read = () => {
    if (index >= wire.length) throw new Error('PTC wire value is truncated')
    const token = wire[index]
    index += 1
    if (token === null || typeof token === 'boolean' || typeof token === 'number' || typeof token === 'string') {
      return token
    }
    if (Array.isArray(token) || typeof token !== 'object') {
      throw new Error('unsupported PTC wire token')
    }
    if (token.kind === 'array' && Number.isSafeInteger(token.length) && token.length >= 0) {
      const items = []
      for (let count = 0; count < token.length; count += 1) items.push(read())
      return items
    }
    if (token.kind === 'object' && Array.isArray(token.keys)) {
      const value = {}
      for (const key of token.keys) {
        if (typeof key !== 'string') throw new Error('PTC wire object keys must be strings')
        Object.defineProperty(value, key, {
          value: read(),
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
      return value
    }
    throw new Error(`unsupported PTC wire token kind ${JSON.stringify(token.kind)}`)
  }
  const value = read()
  if (index !== wire.length) throw new Error('PTC wire value has trailing tokens')
  return value
}

/**
 * Host side of one PTC worker control channel.
 *
 * The host owns every deadline: worker calls never time out here, so a test
 * that loses the worker fails through `failure` or its own timeout.
 */
export class PtcWorkerHost {
  /**
   * @param {import('node:stream').Duplex} control - parent end of the worker's fd 7 pipe.
   * @param {object} [options]
   * @param {number} [options.maxMessageBytes] - control message limit shared with the worker.
   * @param {(global: string, name: string, args: unknown) => unknown} [options.invoke] - binding implementation.
   */
  constructor(control, { maxMessageBytes = PTC_DEFAULT_MAX_MESSAGE_BYTES, invoke } = {}) {
    this.control = control
    this.maxMessageBytes = maxMessageBytes
    this.invoke = invoke
    /** Every event received, in order, as `{ method, args }`. */
    this.events = []
    /** Texts delivered through `log` events. */
    this.logs = []
    /** Image ids delivered through `image` events. */
    this.images = []
    /** Number of `outputLimit` events. */
    this.outputLimitCount = 0
    /** Binding calls received as `{ global, name, args }` with decoded arguments. */
    this.invocations = []
    /** First channel failure as `{ error, kind }`, or undefined. */
    this.failure = undefined
    this.pending = new Map()
    this.sequence = 0
    this.buffer = Buffer.alloc(0)
    this.closing = false
    this.ready = Promise.withResolvers()
    this.ready.promise.catch(() => {})

    control.on('data', chunk => this.#receive(chunk))
    control.on('error', error => this.#fail(error, 'io'))
    control.on('end', () => this.#onPeerClose('control channel ended'))
    control.on('close', () => this.#onPeerClose('control channel closed'))
  }

  /**
   * Call one worker function and wait for its response.
   *
   * @param {string} method - worker function name.
   * @param {unknown[]} [args] - JSON arguments.
   * @returns {Promise<unknown>} the worker's response value.
   */
  call(method, args = []) {
    if (this.failure !== undefined) return Promise.reject(this.failure.error)
    if (this.closing) return Promise.reject(new Error('control channel is closing'))
    this.sequence += 1
    const id = `host-${this.sequence}`
    const result = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
    })
    this.#post({ t: 'q', i: id, m: method, a: args })
    return result
  }

  /**
   * Evaluate one program.
   *
   * @param {string} cwd - directory the worker changes into.
   * @param {Record<string, unknown>} data - `run` payload: code, format, limits, namespaces.
   * @returns {Promise<{ value?: unknown, error?: { kind: string, message: string } }>} completion fragment.
   */
  run(cwd, data) {
    return this.call('run', [cwd, data])
  }

  /**
   * Half-close the control pipe and wait until the write side is flushed.
   *
   * @returns {Promise<void>}
   */
  async close() {
    this.closing = true
    if (this.control.destroyed || this.control.writableEnded) return
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 5000)
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      this.control.once('finish', done)
      this.control.once('close', done)
      this.control.once('error', done)
      this.control.end()
    })
  }

  #receive(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    for (let newline = this.buffer.indexOf(10); newline !== -1; newline = this.buffer.indexOf(10)) {
      const line = this.buffer.subarray(0, newline)
      this.buffer = this.buffer.subarray(newline + 1)
      this.#handleLine(line)
    }
  }

  #handleLine(line) {
    try {
      if (line.length === 0 || line[0] !== 0x7b) {
        throw new Error('control message is not a JSON object')
      }
      if (line.length > this.maxMessageBytes) {
        throw new Error(`RPC message exceeds ${this.maxMessageBytes} bytes`)
      }
      const message = JSON.parse(line.toString('utf8'))
      if (message === null || typeof message !== 'object') {
        throw new Error('control message is not a JSON object')
      }
      if (message.t === 'q') this.#handleQuery(message)
      else this.#settle(message)
    } catch (error) {
      this.#fail(error, 'protocol')
    }
  }

  async #handleQuery(message) {
    const { i: id, m: method, a: args } = message
    if (id === undefined) {
      try {
        this.#recordEvent(method, args)
      } catch (error) {
        this.#fail(error, 'protocol')
      }
      return
    }
    try {
      const result = await this.#dispatch(method, args)
      this.#post({ t: 's', i: id, r: result })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.#post({ t: 's', i: id, e: { message: detail } })
    }
  }

  #recordEvent(method, args) {
    this.events.push({ method, args })
    if (method === 'ready') {
      const version = args[0]
      if (version !== PTC_PROTOCOL_VERSION) {
        const detail = `bootstrap protocol mismatch: expected ${PTC_PROTOCOL_VERSION}, got ${JSON.stringify(version)}`
        this.#fail(new Error(detail), 'protocol')
        return
      }
      this.ready.resolve(version)
    } else if (method === 'log') {
      this.logs.push(args[0])
    } else if (method === 'image') {
      this.images.push(args[0])
    } else if (method === 'outputLimit') {
      this.outputLimitCount += 1
    }
  }

  async #dispatch(method, args) {
    if (method === 'invoke') {
      const [global, name, wire] = args
      const decoded = decodePtcWire(wire)
      this.invocations.push({ global, name, args: decoded })
      if (this.invoke === undefined) throw new Error(`no host binding is registered for ${global}.${name}`)
      const value = await this.invoke(global, name, decoded)
      return { value: encodePtcWire(value) }
    }
    if (method === 'initialized') return undefined
    throw new Error(`function "${method}" not found`)
  }

  #settle(message) {
    const pending = this.pending.get(message.i)
    if (pending === undefined) return
    this.pending.delete(message.i)
    if (message.e !== undefined && message.e !== null) {
      const detail = typeof message.e === 'object' && message.e !== null ? message.e.message : message.e
      pending.reject(new Error(String(detail)))
    } else {
      pending.resolve(message.r)
    }
  }

  #post(message) {
    if (this.failure !== undefined || this.closing) return
    const line = `${JSON.stringify(message)}\n`
    if (this.control.writableLength + Buffer.byteLength(line) > this.maxMessageBytes) {
      this.#fail(new Error(`control output exceeds ${this.maxMessageBytes} queued bytes`), 'protocol')
      return
    }
    try {
      this.control.write(line)
    } catch (error) {
      this.#fail(error, 'io')
    }
  }

  #onPeerClose(message) {
    if (this.closing) return
    this.#fail(new Error(message), 'closed')
  }

  #fail(error, kind) {
    if (this.failure !== undefined) return
    this.failure = { error, kind }
    this.ready.reject(error)
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }
}
