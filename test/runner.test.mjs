import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  addUncoveredReadRoot,
  dedupeWindowsPaths,
  enumerateExistingDriveRoots,
} from '../src/paths.js'
import { POLICY_VERSION, encodeRunnerPolicy } from '../src/runner-policy.js'
import { checkMxcHost } from './support/mxc-host.mjs'

const runner = fileURLToPath(new URL('../runner.js', import.meta.url))
const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'
const mxc = await checkMxcHost()
const mxcSkip = mxc.available ? false : mxc.reason

/** Resolve pwsh from PATH for the optional PowerShell integration test. */
function findPwsh() {
  if (process.platform !== 'win32') return undefined
  const lookup = spawnSync('where.exe', ['pwsh.exe'], { encoding: 'utf8', windowsHide: true })
  if (lookup.status === 0) {
    const found = lookup.stdout.split(/\r?\n/u).map(line => line.trim()).find(Boolean)
    if (found !== undefined && existsSync(found)) return found
  }
  for (const candidate of [
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
  ]) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const pwsh = findPwsh()

function tempRoot(t, prefix = 'dsh-mxc-runner-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return realpathSync.native(root)
}

function policyFor(mode, workspace, extras = []) {
  const ambient = enumerateExistingDriveRoots()
  if (mode === 'read-only') {
    return {
      version: POLICY_VERSION,
      mode,
      workspaceRoot: workspace,
      readwritePaths: [],
      readonlyPaths: addUncoveredReadRoot(ambient, workspace),
    }
  }
  return {
    version: POLICY_VERSION,
    mode,
    workspaceRoot: workspace,
    readwritePaths: dedupeWindowsPaths([workspace, ...extras]),
    readonlyPaths: dedupeWindowsPaths(ambient),
  }
}

function rawRun(args, options = {}) {
  return spawnSync(process.execPath, [runner, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    ...options,
  })
}

/**
 * Spawn the runner asynchronously so the test process can serve loopback HTTP.
 *
 * @returns {Promise<{ code: number | null, signal: string | null, stdout: string, stderr: string }>}
 */
function runRunner({ policy, argv, cwd, env = process.env, timeoutMs = 30000 }) {
  const encoded = encodeRunnerPolicy(policy)
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runner, '--policy', encoded, '--', ...argv], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer
    const finish = callback => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      callback()
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
    })
    child.stderr.on('data', chunk => {
      stderr += chunk
    })
    timer = setTimeout(() => {
      finish(() => {
        try {
          child.kill()
        } catch {
          // Best-effort teardown; the assertion below still reports the timeout.
        }
        reject(new Error(`runner timed out after ${timeoutMs}ms\nstdout:\n${stdout}\nstderr:\n${stderr}`))
      })
    }, timeoutMs)
    child.on('error', error => finish(() => reject(error)))
    child.on('close', (code, signal) => finish(() => resolve({ code, signal, stdout, stderr })))
  })
}

test('prelaunch failures emit mxc-runner: and exit 127 without starting the workload', {
  skip: windowsSkip,
}, t => {
  const root = tempRoot(t)
  const marker = join(root, 'marker.txt')
  const markerScript = 'require("node:fs").writeFileSync(process.argv[1], "started")'
  const tail = [process.execPath, '-e', markerScript, marker]

  const assertStartupFailure = args => {
    const result = rawRun(args, { cwd: root })
    assert.equal(result.status, 127, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /^mxc-runner: /mu)
    const lines = result.stderr.trimEnd().split(/\r?\n/u)
    assert.equal(lines.length, 1, `startup failure must be one stderr line, got:\n${result.stderr}`)
    assert.equal(existsSync(marker), false, 'no workload may start after a prelaunch failure')
  }

  assertStartupFailure([])
  assertStartupFailure(['--policy', 'not-base64url!', '--', ...tail])
  assertStartupFailure(['--policy', 'abc', ...tail])

  const tamperedReadOnly = Buffer.from(JSON.stringify({
    version: POLICY_VERSION,
    mode: 'read-only',
    workspaceRoot: root,
    readwritePaths: [root],
    readonlyPaths: [],
  }), 'utf8').toString('base64url')
  assertStartupFailure(['--policy', tamperedReadOnly, '--', ...tail])

  const volumeWrite = Buffer.from(JSON.stringify({
    version: POLICY_VERSION,
    mode: 'workspace-write',
    workspaceRoot: 'C:\\',
    readwritePaths: ['C:\\'],
    readonlyPaths: [],
  }), 'utf8').toString('base64url')
  assertStartupFailure(['--policy', volumeWrite, '--', ...tail])
})

test('forwards workload exit codes and keeps workload exit 127 distinct from startup failure', {
  skip: windowsSkip || mxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const policy = policyFor('read-only', workspace)

  const exit7 = await runRunner({
    policy,
    argv: [process.execPath, '-e', 'process.exit(7)'],
    cwd: workspace,
  })
  assert.equal(exit7.code, 7, `stderr:\n${exit7.stderr}`)
  assert.equal(exit7.stderr.includes('mxc-runner:'), false)

  const exit127 = await runRunner({
    policy,
    argv: [process.execPath, '-e', 'process.exit(127)'],
    cwd: workspace,
  })
  assert.equal(exit127.code, 127, `stderr:\n${exit127.stderr}`)
  assert.equal(exit127.stderr.includes('mxc-runner:'), false, 'a workload exit 127 must not impersonate a startup failure')
})

test('reports a workload executable that MXC cannot launch as a runner startup failure', {
  skip: windowsSkip || mxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const result = await runRunner({
    policy: policyFor('read-only', workspace),
    cwd: workspace,
    argv: ['C:\\does-not-exist\\mxc-missing-executable.exe'],
  })
  assert.equal(result.code, 127, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stderr, /^mxc-runner: /mu)
  assert.equal(result.stderr.trimEnd().split(/\r?\n/u).length, 1, `stderr:\n${result.stderr}`)
})

test('read-only permits ambient reads and container-temp writes while denying workspace and outside writes', {
  skip: windowsSkip || mxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside')
  mkdirSync(workspace)
  mkdirSync(outside)
  writeFileSync(join(workspace, 'read.txt'), 'workspace-data')
  writeFileSync(join(outside, 'outside.txt'), 'outside-data')

  const workspaceWriteTarget = join(workspace, 'new-file.txt')
  const outsideWriteTarget = join(outside, 'new-file.txt')
  const probe = `
const fs = require('node:fs');
const path = require('node:path');
const out = {};
const read = (name, file) => { try { out[name] = fs.readFileSync(file, 'utf8'); } catch (error) { out[name + 'Error'] = error.code || error.message; } };
const write = (name, file, data) => { try { fs.writeFileSync(file, data); out[name] = 'ok'; } catch (error) { out[name + 'Error'] = error.code || error.message; } };
const [workspaceRead, outsideRead, workspaceWrite, outsideWrite] = process.argv.slice(1);
read('workspaceRead', workspaceRead);
read('outsideRead', outsideRead);
write('workspaceWrite', workspaceWrite, 'workspace-write-attempt');
write('outsideWrite', outsideWrite, 'outside-write-attempt');
const tempFile = path.join(process.env.TEMP, 'mxc-temp-probe.txt');
write('containerTempWrite', tempFile, 'temp-ok');
read('containerTempRead', tempFile);
out.tempDir = process.env.TEMP;
out.localAppData = process.env.LOCALAPPDATA;
console.log(JSON.stringify(out));
`
  const result = await runRunner({
    policy: policyFor('read-only', workspace),
    cwd: workspace,
    argv: [
      process.execPath,
      '-e',
      probe,
      join(workspace, 'read.txt'),
      join(outside, 'outside.txt'),
      workspaceWriteTarget,
      outsideWriteTarget,
    ],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.workspaceRead, 'workspace-data')
  assert.equal(out.outsideRead, 'outside-data')
  assert.equal(out.workspaceWrite, undefined)
  assert.ok(out.workspaceWriteError, 'workspace write must be denied under read-only')
  assert.equal(out.outsideWrite, undefined)
  assert.ok(out.outsideWriteError, 'outside write must be denied under read-only')
  assert.equal(out.containerTempWrite, 'ok')
  assert.equal(out.containerTempRead, 'temp-ok')
  assert.match(out.tempDir, /Packages\\sandbox\./iu)
  assert.match(out.localAppData, /Packages\\sandbox\./iu)
  assert.equal(existsSync(workspaceWriteTarget), false)
  assert.equal(existsSync(outsideWriteTarget), false)
})

test('workspace-write permits workspace and additional-root writes while denying outside writes', {
  skip: windowsSkip || mxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const extra = join(root, 'extra')
  const outside = join(root, 'outside')
  mkdirSync(workspace)
  mkdirSync(extra)
  mkdirSync(outside)
  writeFileSync(join(outside, 'outside.txt'), 'outside-data')

  const workspaceTarget = join(workspace, 'workspace-write.txt')
  const extraTarget = join(extra, 'extra-write.txt')
  const outsideTarget = join(outside, 'outside-write.txt')
  const probe = `
const fs = require('node:fs');
const out = {};
const write = (name, file) => { try { fs.writeFileSync(file, 'ok'); out[name] = 'ok'; } catch (error) { out[name + 'Error'] = error.code || error.message; } };
const read = (name, file) => { try { out[name] = fs.readFileSync(file, 'utf8'); } catch (error) { out[name + 'Error'] = error.code || error.message; } };
const [workspaceFile, extraFile, outsideFile, outsideRead] = process.argv.slice(1);
write('workspaceWrite', workspaceFile);
write('extraWrite', extraFile);
write('outsideWrite', outsideFile);
read('outsideRead', outsideRead);
out.tempDir = process.env.TEMP;
console.log(JSON.stringify(out));
`
  const result = await runRunner({
    policy: policyFor('workspace-write', workspace, [extra]),
    cwd: workspace,
    argv: [
      process.execPath,
      '-e',
      probe,
      workspaceTarget,
      extraTarget,
      outsideTarget,
      join(outside, 'outside.txt'),
    ],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.workspaceWrite, 'ok')
  assert.equal(out.extraWrite, 'ok')
  assert.equal(out.outsideWrite, undefined)
  assert.ok(out.outsideWriteError, 'outside write must be denied under workspace-write')
  assert.equal(out.outsideRead, 'outside-data')
  assert.match(out.tempDir, /Packages\\sandbox\./iu)
  assert.equal(existsSync(workspaceTarget), true)
  assert.equal(existsSync(extraTarget), true)
  assert.equal(existsSync(outsideTarget), false)
})

test('preserves exact argv tokens, quotes, trailing backslashes, and Unicode through MXC', {
  skip: windowsSkip || mxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const args = [
    'plain',
    'with space',
    'quote"inside',
    'trail\\',
    'C:\\path with space\\',
    '',
    'tab\tinside',
    'line1\nline2',
    'unicode-测试',
  ]
  const result = await runRunner({
    policy: policyFor('read-only', workspace),
    cwd: workspace,
    argv: [
      process.execPath,
      '-e',
      'console.log(JSON.stringify(process.argv.slice(1)))',
      ...args,
    ],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.deepEqual(JSON.parse(result.stdout.trim()), args)
})

test('allows egress, ingress, and host loopback per the approved network mapping', {
  skip: windowsSkip || mxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('mxc-loopback-ok')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const { port } = server.address()
    const script = `
fetch(process.argv[1])
  .then(response => response.text())
  .then(text => { console.log(text); process.exit(0); })
  .catch(error => { console.error(error && error.message ? error.message : String(error)); process.exit(3); });
`
    const result = await runRunner({
      policy: policyFor('read-only', workspace),
      cwd: workspace,
      argv: [process.execPath, '-e', script, `http://127.0.0.1:${port}/`],
    })
    assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
    assert.match(result.stdout, /mxc-loopback-ok/u)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('runs cmd.exe with inherited stdio', {
  skip: windowsSkip || mxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const comspec = process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe'
  const result = await runRunner({
    policy: policyFor('read-only', workspace),
    cwd: workspace,
    argv: [comspec, '/d', '/s', '/c', 'echo mxc-cmd-ok'],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /mxc-cmd-ok/u)
})

test('runs PowerShell with a quoted multi-statement command', {
  skip: windowsSkip || mxcSkip || (pwsh === undefined && 'pwsh.exe was not found'),
}, async t => {
  const workspace = tempRoot(t)
  const result = await runRunner({
    policy: policyFor('read-only', workspace),
    cwd: workspace,
    argv: [
      pwsh,
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Write-Output "mxc-pwsh-ok"; Write-Output ("sum=" + (40 + 2))',
    ],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /mxc-pwsh-ok/u)
  assert.match(result.stdout, /sum=42/u)
})
