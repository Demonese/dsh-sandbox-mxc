import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertRequestProbe } from '../src/base-container.js'
import {
  WXC_CONFIG_ENV,
  WXC_SUPPORTED_ARCHITECTURES,
  buildWxcEnvironment,
  probeWxc,
  probeWxcAsync,
  resolveWxcExecutablePath,
  spawnWxc,
} from '../src/wxc-exec.js'
import { checkWxcHost } from './support/wxc-host.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('builds a child environment with a base64 config and leaves the base untouched', () => {
  const config = { version: '1.0.0', process: { commandLine: 'cmd.exe' } }
  const base = { BASE: 'keep', [WXC_CONFIG_ENV]: 'stale' }
  const env = buildWxcEnvironment(config, base)
  assert.equal(env.BASE, 'keep')
  assert.equal(base[WXC_CONFIG_ENV], 'stale', 'the caller environment must not be mutated')
  assert.notEqual(env[WXC_CONFIG_ENV], 'stale')
  assert.deepEqual(JSON.parse(Buffer.from(env[WXC_CONFIG_ENV], 'base64').toString('utf8')), config)

  const hostEnv = buildWxcEnvironment(undefined, { BASE: 'keep' })
  assert.deepEqual(hostEnv, { BASE: 'keep' })
})

test('maps x64 and arm64 to distinct bundled executables', () => {
  assert.deepEqual(WXC_SUPPORTED_ARCHITECTURES, ['x64', 'arm64'])
  const x64 = resolveWxcExecutablePath('x64')
  const arm64 = resolveWxcExecutablePath('arm64')
  assert.equal(x64, join(root, 'bin', 'wxc-exec.exe'))
  assert.equal(arm64, join(root, 'bin', 'arm64', 'wxc-exec.exe'))
  assert.notEqual(x64, arm64)
  assert.equal(existsSync(x64), true, 'the bundled x64 executable must exist')
  assert.equal(existsSync(arm64), true, 'the bundled arm64 executable must exist')
})

test('rejects CPU architectures without a bundled executable', () => {
  for (const arch of ['ia32', 'arm', 'riscv64']) {
    assert.throws(
      () => resolveWxcExecutablePath(arch),
      error => {
        assert.match(error.message, /wxc-exec supports only x64 and arm64 CPU architectures/u)
        assert.ok(error.message.includes(`no executable is bundled for ${arch}`))
        return true
      },
    )
  }
})

test('defaults to the running CPU architecture and never falls back to x64', () => {
  if (WXC_SUPPORTED_ARCHITECTURES.includes(process.arch)) {
    assert.equal(resolveWxcExecutablePath(), resolveWxcExecutablePath(process.arch))
  } else {
    assert.throws(() => resolveWxcExecutablePath(), /wxc-exec supports only x64 and arm64/u)
  }
})

test('probe and spawn resolve the architecture before any launch', () => {
  const moduleUrl = pathToFileURL(join(root, 'src', 'wxc-exec.js')).href
  const script = [
    "Object.defineProperty(process, 'arch', { value: 'ia32' })",
    `const { probeWxc, probeWxcAsync, spawnWxc } = await import(${JSON.stringify(moduleUrl)})`,
    'const messages = []',
    'try { probeWxc() } catch (error) { messages.push(error.message) }',
    'try { await probeWxcAsync() } catch (error) { messages.push(error.message) }',
    'try { await spawnWxc({}) } catch (error) { messages.push(error.message) }',
    'process.stdout.write(JSON.stringify(messages))',
  ].join('; ')
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  })
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stderr)
  const messages = JSON.parse(result.stdout)
  assert.equal(messages.length, 3)
  for (const message of messages) {
    assert.match(message, /wxc-exec supports only x64 and arm64 CPU architectures/u)
    assert.match(message, /no executable is bundled for ia32/u)
  }
})

test('ships the bundled executor and can run the host probe against it', async t => {
  let executable
  try {
    executable = resolveWxcExecutablePath()
  } catch (error) {
    t.skip(error.message)
    return
  }
  assert.equal(existsSync(executable), true)
  const host = checkWxcHost()
  if (!host.available) {
    t.skip(host.reason)
    return
  }
  assert.doesNotThrow(() => assertRequestProbe(probeWxc()))
  const order = []
  const pending = probeWxcAsync().then(result => {
    order.push('probe')
    return result
  })
  await new Promise(resolve => setImmediate(() => {
    order.push('setImmediate')
    resolve()
  }))
  assert.deepEqual(order, ['setImmediate'], 'the asynchronous probe must not block the event loop')
  assertRequestProbe(await pending)
})

test('rejects unsupported stdio modes before spawning', async () => {
  await assert.rejects(() => spawnWxc({}, { stdio: 'invalid' }), /stdio must be 'inherit' or 'pipes'/u)
})

test('rejects a non-boolean captureStderr option before spawning', async () => {
  await assert.rejects(
    () => spawnWxc({}, { stdio: 'inherit', captureStderr: 'yes' }),
    /captureStderr must be a boolean/u,
  )
})

test('surfaces wxc-exec request probe failures with its stderr detail', {
  skip: process.platform !== 'win32' && 'wxc-exec is a Windows executable',
}, async () => {
  assert.throws(
    () => probeWxc({}),
    /wxc-exec --probe exited with code 1: Configuration parse error/u,
  )
  await assert.rejects(
    () => probeWxcAsync({}),
    /wxc-exec --probe exited with code 1: Configuration parse error/u,
  )
})
