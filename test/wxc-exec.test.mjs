import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { assertRequestProbe } from '../src/base-container.js'
import {
  WXC_CONFIG_ENV,
  WXC_EXECUTABLE_PATH,
  buildWxcEnvironment,
  probeWxc,
  spawnWxc,
} from '../src/wxc-exec.js'
import { checkWxcHost } from './support/wxc-host.mjs'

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

test('ships the bundled executor and can run the host probe against it', t => {
  assert.equal(existsSync(WXC_EXECUTABLE_PATH), true)
  const host = checkWxcHost()
  if (!host.available) {
    t.skip(host.reason)
    return
  }
  assert.doesNotThrow(() => assertRequestProbe(probeWxc()))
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
}, () => {
  assert.throws(
    () => probeWxc({}),
    /wxc-exec --probe exited with code 1: Configuration parse error/u,
  )
})
