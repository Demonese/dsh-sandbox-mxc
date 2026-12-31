import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  enumerateExistingDriveRoots,
  isWindowsPathCovered,
  isWindowsVolumeRoot,
  windowsPathKey,
} from '../src/paths.js'
import { decodeRunnerPolicy } from '../src/runner-policy.js'
import { findDshRuntimeRoot, registerDshPeers } from './support/dsh-runtime.mjs'
import { checkWxcHost } from './support/wxc-host.mjs'

const runtimeRoot = findDshRuntimeRoot()
if (runtimeRoot !== undefined) registerDshPeers(runtimeRoot)

const dshSkip = runtimeRoot === undefined
  ? 'DSH peer packages are unavailable (set DSH_INSTALL_DIR or install devDependencies)'
  : false
const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'
const wxc = checkWxcHost()
const wxcSkip = wxc.available ? false : wxc.reason

const runnerPath = fileURLToPath(new URL('../runner.js', import.meta.url))

async function withProvider(run, config) {
  const { Context } = await import('@deepseek-ai/cordis')
  const entry = await import('../index.js')
  const ctx = new Context()
  const fiber = ctx.plugin(entry, config)
  await fiber
  try {
    return await run(ctx, entry.MxcSandboxProvider)
  } finally {
    await fiber.dispose()
  }
}

function tempRoot(t, prefix = 'dsh-mxc-provider-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return realpathSync.native(root)
}

test('MxcSandboxProvider registers as ctx.sandbox and keeps describe() undefined', { skip: dshSkip }, async () => {
  const { SandboxProvider } = await import('@deepseek-ai/dsh-sandbox')
  const { apply, MxcSandboxProvider } = await import('../index.js')

  const ctx = new (await import('@deepseek-ai/cordis')).Context()
  const fiber = ctx.plugin(apply)
  await fiber
  try {
    assert.ok(ctx.sandbox instanceof MxcSandboxProvider)
    assert.ok(ctx.sandbox instanceof SandboxProvider)
    assert.equal(await ctx.sandbox.describe(), undefined)
  } finally {
    await fiber.dispose()
  }
})

test('maps read-only and workspace-write policies into enforced runner argv and facts', {
  skip: dshSkip || windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const extra = join(root, 'extra')
  mkdirSync(workspace)
  mkdirSync(extra)

  const { classifyRunnerFailure, matchesSignature } = await import('@deepseek-ai/dsh-sandbox')
  const callerReadOnly = ['cmd.exe', '/c', 'echo', 'read only']
  const callerWrite = ['cmd.exe', '/c', 'exit', '0']

  await withProvider(async ctx => {
    const readOnly = await ctx.sandbox.confine(callerReadOnly, {
      mode: 'read-only',
      workspaceRoot: workspace,
      additionalWritableRoots: [extra],
    })
    assert.equal(readOnly.argv[0], process.execPath)
    assert.equal(readOnly.argv[1], runnerPath)
    assert.equal(existsSync(readOnly.argv[1]), true)
    assert.equal(readOnly.argv[2], '--policy')
    assert.equal(readOnly.argv[4], '--')
    assert.deepEqual(readOnly.argv.slice(5), callerReadOnly)
    assert.equal(readOnly.enforcement, 'partial')
    assert.deepEqual(readOnly.denialSignatures, [
      'access is denied',
      'access to the path',
      'permission denied',
      'operation not permitted',
    ])
    assert.deepEqual(readOnly.runnerFailureRules, [{
      allowedExitCodes: [127],
      fatalSignatures: ['mxc-runner: '],
    }])

    const readOnlyPayload = decodeRunnerPolicy(readOnly.argv[3])
    assert.equal(readOnlyPayload.mode, 'read-only')
    assert.equal(readOnlyPayload.workspaceRoot, workspace)
    assert.deepEqual(readOnlyPayload.readwritePaths, [])
    for (const driveRoot of enumerateExistingDriveRoots()) {
      assert.ok(readOnlyPayload.readonlyPaths.includes(driveRoot), `readonlyPaths must include ${driveRoot}`)
    }
    assert.equal(
      readOnlyPayload.readonlyPaths.some(path => windowsPathKey(path) === windowsPathKey(extra)),
      false,
      'read-only mode must not grant additionalWritableRoots',
    )

    assert.deepEqual(classifyRunnerFailure(127, 'mxc-runner: startup refused\n', readOnly.runnerFailureRules), {
      detail: 'mxc-runner: startup refused',
    })
    assert.equal(classifyRunnerFailure(127, 'workload exited 127\n', readOnly.runnerFailureRules), undefined)
    assert.equal(classifyRunnerFailure(0, 'mxc-runner: should not match\n', readOnly.runnerFailureRules), undefined)
    assert.equal(matchesSignature(1, 'Access is denied.\n', readOnly.denialSignatures), true)
    assert.equal(matchesSignature(1, 'Access to the path is denied.\n', readOnly.denialSignatures), true)

    const workspaceWrite = await ctx.sandbox.confine(callerWrite, {
      mode: 'workspace-write',
      workspaceRoot: workspace,
      additionalWritableRoots: [extra],
    })
    assert.deepEqual(workspaceWrite.argv.slice(5), callerWrite)
    assert.equal(workspaceWrite.enforcement, 'partial')
    const writePayload = decodeRunnerPolicy(workspaceWrite.argv[3])
    assert.equal(writePayload.mode, 'workspace-write')
    assert.equal(writePayload.workspaceRoot, workspace)
    assert.deepEqual(
      writePayload.readwritePaths.map(windowsPathKey).sort(),
      [workspace, extra].map(windowsPathKey).sort(),
    )
    for (const path of writePayload.readwritePaths) {
      assert.equal(isWindowsVolumeRoot(path), false)
    }
    for (const driveRoot of enumerateExistingDriveRoots()) {
      assert.ok(writePayload.readonlyPaths.includes(driveRoot), `readonlyPaths must include ${driveRoot}`)
    }
  })
})

test('reads the Host LOCALAPPDATA on every confine call', {
  skip: dshSkip || windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const first = join(root, 'host-local-first')
  const second = join(root, 'host-local-second')
  mkdirSync(workspace)
  mkdirSync(first)
  mkdirSync(second)

  await withProvider(async ctx => {
    const caller = ['cmd.exe', '/c', 'exit', '0']
    const request = { mode: 'read-only', workspaceRoot: workspace }
    // Warm the host probe before swapping the Host environment.
    await ctx.sandbox.confine(caller, request)
    const previous = process.env.LOCALAPPDATA
    try {
      process.env.LOCALAPPDATA = first
      const firstConfined = await ctx.sandbox.confine(caller, request)
      assert.equal(decodeRunnerPolicy(firstConfined.argv[3]).hostLocalAppData, first)

      process.env.LOCALAPPDATA = second
      const secondConfined = await ctx.sandbox.confine(caller, request)
      assert.equal(decodeRunnerPolicy(secondConfined.argv[3]).hostLocalAppData, second)

      process.env.LOCALAPPDATA = join(root, 'missing-local')
      const missingConfined = await ctx.sandbox.confine(caller, request)
      assert.equal(decodeRunnerPolicy(missingConfined.argv[3]).hostLocalAppData, undefined)
    } finally {
      if (previous === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = previous
    }
  })
})

test('configures persistent per-session temp directories and keeps them out of DSH readwritePaths', {
  skip: dshSkip || windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const sessionTempRoot = join(root, 'session-temp')
  mkdirSync(workspace)

  await withProvider(async ctx => {
    const caller = ['cmd.exe', '/c', 'exit', '0']
    const first = await ctx.sandbox.confine(caller, {
      mode: 'read-only',
      workspaceRoot: workspace,
      sessionId: 'session-one',
    })
    const firstPayload = decodeRunnerPolicy(first.argv[3])
    assert.ok(firstPayload.sessionTempDir, 'configured session temp must be attached')
    assert.equal(isWindowsPathCovered(sessionTempRoot, firstPayload.sessionTempDir), true)
    assert.equal(existsSync(firstPayload.sessionTempDir), true)
    assert.deepEqual(firstPayload.readwritePaths, [], 'DSH read-only policy itself must stay write-free')

    const second = await ctx.sandbox.confine(caller, {
      mode: 'read-only',
      workspaceRoot: workspace,
      sessionId: 'session-one',
    })
    assert.equal(decodeRunnerPolicy(second.argv[3]).sessionTempDir, firstPayload.sessionTempDir)

    const other = await ctx.sandbox.confine(caller, {
      mode: 'read-only',
      workspaceRoot: workspace,
      sessionId: 'session-two',
    })
    const otherTemp = decodeRunnerPolicy(other.argv[3]).sessionTempDir
    assert.ok(otherTemp)
    assert.notEqual(windowsPathKey(otherTemp), windowsPathKey(firstPayload.sessionTempDir))
    assert.equal(existsSync(otherTemp), true)

    const agentless = await ctx.sandbox.confine(caller, {
      mode: 'read-only',
      workspaceRoot: workspace,
    })
    assert.equal(decodeRunnerPolicy(agentless.argv[3]).sessionTempDir, undefined)

    const workspaceWrite = await ctx.sandbox.confine(caller, {
      mode: 'workspace-write',
      workspaceRoot: workspace,
      sessionId: 'session-one',
    })
    const writePayload = decodeRunnerPolicy(workspaceWrite.argv[3])
    assert.equal(writePayload.sessionTempDir, firstPayload.sessionTempDir)
    assert.deepEqual(
      writePayload.readwritePaths.map(windowsPathKey),
      [workspace].map(windowsPathKey),
      'session temp is a separate provider attachment, not a DSH additionalWritableRoot',
    )
  }, { sessionTempRoot })
})

test('rejects a configured session temp root that overlaps the session workspace', {
  skip: dshSkip || windowsSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const { SandboxPreparationError } = await import('@deepseek-ai/dsh-sandbox')

  await withProvider(async ctx => {
    await assert.rejects(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], {
        mode: 'read-only',
        workspaceRoot: workspace,
        sessionId: 'overlapping-session',
      }),
      error => {
        assert.ok(error instanceof SandboxPreparationError, `expected SandboxPreparationError, got ${error?.name}: ${error?.message}`)
        assert.equal(error.code, 'SANDBOX_INVALID_TEMP_ROOT')
        assert.match(error.message, /must be outside the session workspace/u)
        return true
      },
    )
  }, { sessionTempRoot: join(workspace, 'session-temp') })
})

test('executes a configured session temp end to end and retains its file after exit', {
  skip: dshSkip || windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const sessionTempRoot = join(root, 'session-temp')
  mkdirSync(workspace)
  const script = `
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(process.env.TEMP, 'provider-session-temp.txt');
fs.writeFileSync(file, 'provider-temp-data');
console.log(JSON.stringify({
  temp: process.env.TEMP,
  tmp: process.env.TMP,
  tmpdir: process.env.TMPDIR,
  localAppData: process.env.LOCALAPPDATA,
  file,
}));
`

  await withProvider(async ctx => {
    const confined = await ctx.sandbox.confine([process.execPath, '-e', script], {
      mode: 'read-only',
      workspaceRoot: workspace,
      sessionId: 'provider-session-temp-e2e',
    })
    const payload = decodeRunnerPolicy(confined.argv[3])
    assert.ok(payload.sessionTempDir)
    const result = spawnSync(confined.argv[0], confined.argv.slice(1), {
      cwd: workspace,
      env: process.env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    })
    assert.equal(result.error, undefined)
    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
    assert.equal(result.stderr.includes('mxc-runner:'), false)
    const out = JSON.parse(result.stdout.trim())
    assert.equal(out.temp, payload.sessionTempDir)
    assert.equal(out.tmp, payload.sessionTempDir)
    assert.equal(out.tmpdir, payload.sessionTempDir)
    assert.match(out.localAppData, /Packages\\sandbox\./iu)
    assert.equal(out.file, join(payload.sessionTempDir, 'provider-session-temp.txt'))
    assert.equal(readFileSync(out.file, 'utf8'), 'provider-temp-data')
    assert.equal(existsSync(payload.sessionTempDir), true)
  }, { sessionTempRoot })
})

test('rejects unenforceable policies, volume-root writes, and invalid argv before MXC', {
  skip: dshSkip || windowsSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const missing = join(root, 'missing')
  mkdirSync(workspace)

  const { SandboxInvalidRootError } = await import('@deepseek-ai/dsh-sandbox')

  const expectInvalidRoot = async (promise, pattern) => {
    await assert.rejects(promise, error => {
      assert.ok(error instanceof SandboxInvalidRootError, `expected SandboxInvalidRootError, got ${error?.name}: ${error?.message}`)
      assert.equal(error.code, 'SANDBOX_INVALID_ROOT')
      assert.match(error.message, pattern)
      return true
    })
  }

  await withProvider(async ctx => {
    await expectInvalidRoot(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], { mode: 'workspace-write', workspaceRoot: 'C:\\' }),
      /volume root/u,
    )
    await expectInvalidRoot(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], {
        mode: 'workspace-write',
        workspaceRoot: workspace,
        additionalWritableRoots: ['C:\\'],
      }),
      /volume root/u,
    )
    await expectInvalidRoot(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], { mode: 'workspace-write', workspaceRoot: missing }),
      /existing directory/u,
    )
    await expectInvalidRoot(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], {
        mode: 'workspace-write',
        workspaceRoot: workspace,
        additionalWritableRoots: [missing],
      }),
      /cannot read|existing directory/u,
    )
    await expectInvalidRoot(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], { mode: 'workspace-write', workspaceRoot: 'relative' }),
      /absolute/u,
    )
    const junctionRoot = join(root, 'junction-root')
    try {
      symlinkSync(workspace, junctionRoot, 'junction')
    } catch {
      // Creating a junction can be unavailable in some environments; the DSH
      // validator's symlink rejection is also covered by its own contract.
    }
    if (existsSync(junctionRoot)) {
      await expectInvalidRoot(
        ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], {
          mode: 'workspace-write',
          workspaceRoot: workspace,
          additionalWritableRoots: [junctionRoot],
        }),
        /physical directory|symlink/u,
      )
    }

    await assert.rejects(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], { mode: 'danger-full-access', workspaceRoot: workspace }),
      /only supports read-only and workspace-write/u,
    )
    await assert.rejects(
      ctx.sandbox.confine([], { mode: 'read-only', workspaceRoot: workspace }),
      /argv/u,
    )
    await assert.rejects(
      ctx.sandbox.confine(['node.exe', 'bad\0arg'], { mode: 'read-only', workspaceRoot: workspace }),
      /NUL/u,
    )
    await assert.rejects(
      ctx.sandbox.confine(['x', 'a'.repeat(40000)], { mode: 'read-only', workspaceRoot: workspace }),
      /Windows allows at most/u,
    )
    const aborted = new AbortController()
    aborted.abort()
    await assert.rejects(
      ctx.sandbox.confine(['cmd.exe', '/c', 'exit', '0'], { mode: 'read-only', workspaceRoot: workspace }, aborted.signal),
      error => {
        assert.equal(error.name, 'AbortError')
        return true
      },
    )
  })
})

test('provider-wrapped argv executes through the runner and enforces workspace-write/read-only', {
  skip: dshSkip || windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const writeMarker = join(workspace, 'provider-write.txt')
  const deniedMarker = join(workspace, 'provider-denied.txt')

  const writeScript = 'require("node:fs").writeFileSync(process.argv[1], "provider-roundtrip")'
  const writeArgv = [process.execPath, '-e', writeScript, writeMarker]
  const denyScript = 'const fs = require("node:fs"); let result = "none"; try { fs.writeFileSync(process.argv[1], "x"); result = "allowed"; } catch (error) { result = error.code || error.message } console.log(result)'
  const denyArgv = [process.execPath, '-e', denyScript, deniedMarker]

  await withProvider(async ctx => {
    const writeConfined = await ctx.sandbox.confine(writeArgv, {
      mode: 'workspace-write',
      workspaceRoot: workspace,
    })
    const writeResult = spawnSync(writeConfined.argv[0], writeConfined.argv.slice(1), {
      cwd: workspace,
      encoding: 'utf8',
      env: process.env,
      windowsHide: true,
      timeout: 30000,
    })
    assert.equal(writeResult.error, undefined)
    assert.equal(writeResult.status, 0, `stdout:\n${writeResult.stdout}\nstderr:\n${writeResult.stderr}`)
    assert.equal(writeResult.stderr.includes('mxc-runner:'), false)
    assert.equal(readFileSync(writeMarker, 'utf8'), 'provider-roundtrip')

    const readOnlyConfined = await ctx.sandbox.confine(denyArgv, {
      mode: 'read-only',
      workspaceRoot: workspace,
    })
    const denyResult = spawnSync(readOnlyConfined.argv[0], readOnlyConfined.argv.slice(1), {
      cwd: workspace,
      encoding: 'utf8',
      env: process.env,
      windowsHide: true,
      timeout: 30000,
    })
    assert.equal(denyResult.error, undefined)
    assert.equal(denyResult.status, 0, `stdout:\n${denyResult.stdout}\nstderr:\n${denyResult.stderr}`)
    assert.equal(denyResult.stderr.includes('mxc-runner:'), false)
    const denial = denyResult.stdout.trim()
    assert.ok(
      denial === 'EPERM' || denial === 'EACCES',
      `the workload must attempt and observe the write denial, got ${JSON.stringify(denial)}`,
    )
    assert.equal(existsSync(deniedMarker), false)
  })
})
