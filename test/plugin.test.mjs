import assert from 'node:assert/strict'
import test from 'node:test'
import { findDshRuntimeRoot, registerDshPeers } from './support/dsh-runtime.mjs'

const runtimeRoot = findDshRuntimeRoot()
if (runtimeRoot !== undefined) registerDshPeers(runtimeRoot)

const dshSkip = runtimeRoot === undefined
  ? 'DSH peer packages are unavailable (set DSH_INSTALL_DIR or install devDependencies)'
  : false

test('exports the named apply(ctx) plugin entry without a default export', async () => {
  const entry = await import('../index.js')
  assert.equal(typeof entry.apply, 'function')
  assert.equal(entry.default, undefined)
})

test('exports a validated sessionTempRoot config schema with the feature disabled by default', async () => {
  const { Config } = await import('../index.js')
  assert.deepEqual(Config({}), { sessionTempRoot: '' })
  assert.deepEqual(
    Config({ sessionTempRoot: 'C:\\Users\\tester\\AppData\\Local\\dsh-sandbox-mxc\\sessions' }),
    { sessionTempRoot: 'C:\\Users\\tester\\AppData\\Local\\dsh-sandbox-mxc\\sessions' },
  )
  assert.throws(() => Config({ sessionTempRoot: 7 }), /sessionTempRoot/u)
})

test('rejects a non-absolute sessionTempRoot while loading the plugin', { skip: dshSkip }, async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const entry = await import('../index.js')
  const ctx = new Context()
  const fiber = ctx.plugin(entry, { sessionTempRoot: 'relative' })
  await assert.rejects(async () => {
    await fiber
  }, /sessionTempRoot must be an absolute local Windows directory path/u)
  assert.equal(ctx.get('sandbox', false), undefined)
  await fiber.dispose()
})

test('registers the support-status route only with an optional connection service', { skip: dshSkip }, async () => {
  const { Context, Service } = await import('@deepseek-ai/cordis')
  const entry = await import('../index.js')
  const routes = []
  class FakeConnection extends Service {
    constructor(ctx) {
      super(ctx, 'connection')
      this.fetch = {
        register: route => {
          routes.push(route)
          return () => {
            const index = routes.indexOf(route)
            if (index !== -1) routes.splice(index, 1)
          }
        },
      }
    }
  }
  const ctx = new Context()
  const connection = ctx.plugin(FakeConnection)
  await connection
  const fiber = ctx.plugin(entry)
  await fiber
  await new Promise(resolve => setImmediate(resolve))
  try {
    assert.equal(routes.length, 1)
    assert.equal(routes[0].path, '/api/sandbox-mxc/support-status')
    assert.deepEqual(routes[0].methods, ['GET'])
  } finally {
    await fiber.dispose()
    await connection.dispose()
  }
  assert.equal(routes.length, 0)
})

test('mounts MxcSandboxProvider immediately when the sandbox service is free', { skip: dshSkip }, async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { SandboxProvider } = await import('@deepseek-ai/dsh-sandbox')
  const entry = await import('../index.js')
  const { MxcSandboxProvider } = entry
  const ctx = new Context()
  const fiber = ctx.plugin(entry)
  await fiber
  try {
    assert.ok(ctx.get('sandbox') instanceof MxcSandboxProvider)
    assert.ok(ctx.get('sandbox') instanceof SandboxProvider)
  } finally {
    await fiber.dispose()
  }
  assert.equal(ctx.get('sandbox', false), undefined)
})

test('waits for a still-bound previous provider to release the sandbox service', { skip: dshSkip }, async () => {
  const { Context, Service } = await import('@deepseek-ai/cordis')
  const entry = await import('../index.js')
  const { MxcSandboxProvider } = entry
  let releaseConsumer
  const consumerGate = new Promise(resolve => { releaseConsumer = resolve })

  class PreviousProvider extends Service {
    constructor(ctx) {
      super(ctx, 'sandbox')
    }
  }
  class Consumer {
    static inject = ['sandbox']
    constructor(ctx) {
      // Keep the consumer unloading so the previous provider cannot finish
      // unloading and drop its binding yet, as with real sandbox consumers.
      ctx.effect(() => async () => { await consumerGate })
    }
  }

  const ctx = new Context()
  const previous = ctx.plugin(PreviousProvider)
  await previous
  const consumer = ctx.plugin(Consumer)
  await consumer
  assert.ok(ctx.get('sandbox') instanceof PreviousProvider)

  const disposing = previous.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(ctx.get('sandbox'), undefined, 'strict lookup ignores an unloading provider')
  assert.ok(ctx.get('sandbox', false) instanceof PreviousProvider, 'the old binding still occupies the store')

  const fiber = ctx.plugin(entry)
  await fiber
  try {
    assert.ok(ctx.get('sandbox', false) instanceof PreviousProvider, 'the plugin waits while the old binding exists')
    assert.equal(ctx.get('sandbox') instanceof MxcSandboxProvider, false)

    releaseConsumer()
    await disposing
    await new Promise(resolve => setImmediate(resolve))

    assert.ok(ctx.get('sandbox') instanceof MxcSandboxProvider)
  } finally {
    releaseConsumer()
    await fiber.dispose()
  }
  assert.equal(ctx.get('sandbox', false), undefined)
})
