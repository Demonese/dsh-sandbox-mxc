import assert from 'node:assert/strict'
import test from 'node:test'
import { findDshInstall, registerDshPeers } from './support/dsh-runtime.mjs'

const installDir = findDshInstall()
if (installDir !== undefined) registerDshPeers(installDir)

const skip = installDir === undefined
  ? 'set DSH_INSTALL_DIR to an installed @deepseek-ai/dsh to run the provider test'
  : false

test('MxcSandboxProvider registers as ctx.sandbox and fails closed', { skip }, async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { SandboxUnavailableError } = await import('@deepseek-ai/dsh-sandbox')
  const { default: MxcSandboxProvider, MxcSandboxProvider: NamedProvider } = await import('../index.js')

  assert.equal(MxcSandboxProvider, NamedProvider)

  const ctx = new Context()
  const fiber = ctx.plugin(MxcSandboxProvider)
  await fiber
  try {
    assert.ok(ctx.sandbox instanceof MxcSandboxProvider)
    assert.equal(await ctx.sandbox.describe(), undefined)

    for (const mode of ['read-only', 'workspace-write']) {
      await assert.rejects(
        ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], { mode, workspaceRoot: process.cwd() }),
        error => {
          assert.ok(error instanceof SandboxUnavailableError)
          assert.equal(error.name, 'SandboxUnavailableError')
          assert.equal(error.code, 'SANDBOX_UNAVAILABLE')
          assert.match(error.message, /skeleton/)
          assert.match(error.message, /MXC backend is not implemented/)
          return true
        },
      )
    }
  } finally {
    await fiber.dispose()
  }
})
