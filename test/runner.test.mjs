import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
import { checkWxcHost } from './support/wxc-host.mjs'

const runner = fileURLToPath(new URL('../runner.js', import.meta.url))
const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'
const wxc = checkWxcHost()
const wxcSkip = wxc.available ? false : wxc.reason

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

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message)
    await delay(50)
  }
}

/**
 * Ignore the coverage-instrumentation diagnostic emitted when a confined
 * Node workload cannot write the host coverage directory.
 *
 * `node --test --experimental-test-coverage` injects `NODE_V8_COVERAGE` into
 * Node children even when their spawn env omits it; MXC correctly denies the
 * host write. This only removes that artifact under coverage; all other
 * stderr remains asserted verbatim.
 */
function stderrForAssertions(stderr) {
  if (process.env.NODE_V8_COVERAGE === undefined) return stderr
  return stderr.split(/\r?\n/u)
    .filter(line => !(line.startsWith('EPERM: Failed to write file ') && line.includes('node-coverage-')))
    .join('\n')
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

  const uncReadOnly = Buffer.from(JSON.stringify({
    version: POLICY_VERSION,
    mode: 'read-only',
    workspaceRoot: '\\\\server\\share\\dir',
    readwritePaths: [],
    readonlyPaths: [],
  }), 'utf8').toString('base64url')
  assertStartupFailure(['--policy', uncReadOnly, '--', ...tail])

  const validPolicy = encodeRunnerPolicy({
    version: POLICY_VERSION,
    mode: 'read-only',
    workspaceRoot: root,
    readwritePaths: [],
    readonlyPaths: [],
  })
  const emptyEnvironment = rawRun(['--policy', validPolicy, '--', ...tail], {
    cwd: root,
    env: { ...process.env, LOCALAPPDATA: '' },
  })
  assert.equal(emptyEnvironment.status, 127)
  assert.equal(emptyEnvironment.stdout, '')
  assert.equal(emptyEnvironment.stderr, 'mxc-runner: environment variable LOCALAPPDATA must not be empty\n')
  assert.equal(existsSync(marker), false)
})

test('forwards workload exit codes and keeps workload exit 127 distinct from startup failure', {
  skip: windowsSkip || wxcSkip,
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

test('forwards negative and high 32-bit workload exit codes, noting wxc-exec special diagnostics', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const policy = policyFor('read-only', workspace)
  for (const exitCode of [0xC0000142, -1, 0x100000007]) {
    const direct = spawnSync(process.execPath, ['-e', `process.exit(${exitCode})`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    })
    const result = await runRunner({
      policy,
      cwd: workspace,
      argv: [process.execPath, '-e', `process.exit(${exitCode})`],
    })
    assert.equal(direct.error, undefined)
    assert.notEqual(direct.status, null, `direct child for ${exitCode} should exit normally`)
    assert.equal(
      result.code,
      direct.status,
      `runner and direct child must agree for ${exitCode}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    )
    assert.equal(result.stdout, '')
    if (exitCode === 0xC0000142) {
      // The CLI annotates this workload exit with its launch diagnostic, but
      // only the CLI's own error exit statuses become runner startup failures.
      assert.match(result.stderr, /STATUS_DLL_INIT_FAILED \(0xC0000142\)/u)
      assert.match(result.stderr, /"code":"backend_error"/u)
      assert.equal(result.stderr.includes('mxc-runner:'), false)
    } else {
      assert.equal(stderrForAssertions(result.stderr), '')
    }
  }
})

test('reports a workload executable that wxc-exec cannot launch as a runner startup failure', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const result = await runRunner({
    policy: policyFor('read-only', workspace),
    cwd: workspace,
    argv: ['C:\\does-not-exist\\mxc-missing-executable.exe'],
  })
  assert.equal(result.code, 127, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /"code":"backend_error"/u)
  assert.match(result.stderr, /CreateProcessW/u)
  assert.match(result.stderr, /^mxc-runner: backend_error: /mu)
})

test('read-only permits ambient reads and container-temp writes while denying workspace and outside writes', {
  skip: windowsSkip || wxcSkip,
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
  assert.equal(existsSync(out.tempDir), false, 'container temp directory must be removed after a normal exit')
  assert.equal(existsSync(out.localAppData), false, 'container profile must be removed after a normal exit')
})

test('workspace-write permits workspace and additional-root writes while denying outside writes', {
  skip: windowsSkip || wxcSkip,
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

test('handles spaces, Unicode, shell metacharacters, and a cwd outside the workspace', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'ws space & (中文) 😀')
  const outside = join(root, 'outside cwd (x) & 测试')
  mkdirSync(workspace)
  mkdirSync(outside)
  writeFileSync(join(workspace, 'input.txt'), 'workspace-special')
  writeFileSync(join(outside, 'outside.txt'), 'outside-special')
  const probe = `
const fs = require('node:fs');
const out = { cwd: process.cwd() };
const read = (name, file) => { try { out[name] = fs.readFileSync(file, 'utf8'); } catch (error) { out[name + 'Error'] = error.code || error.message; } };
const write = (name, file) => { try { fs.writeFileSync(file, 'ok'); out[name] = 'ok'; } catch (error) { out[name + 'Error'] = error.code || error.message; } };
const [workspaceFile, outsideFile, ownTarget, outsideTarget] = process.argv.slice(1);
read('workspaceRead', workspaceFile);
read('outsideRead', outsideFile);
write('ownWrite', ownTarget);
write('outsideWrite', outsideTarget);
console.log(JSON.stringify(out));
`
  const ownTarget = join(workspace, 'own-write.txt')
  const outsideTarget = join(outside, 'outside-write.txt')
  const result = await runRunner({
    policy: policyFor('workspace-write', workspace),
    cwd: outside,
    argv: [
      process.execPath,
      '-e',
      probe,
      join(workspace, 'input.txt'),
      join(outside, 'outside.txt'),
      ownTarget,
      outsideTarget,
    ],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.equal(stderrForAssertions(result.stderr), '')
  const out = JSON.parse(result.stdout.trim())
  assert.equal(out.cwd, outside)
  assert.equal(out.workspaceRead, 'workspace-special')
  assert.equal(out.outsideRead, 'outside-special')
  assert.equal(out.ownWrite, 'ok')
  assert.equal(out.outsideWrite, undefined)
  assert.ok(
    out.outsideWriteError === 'EPERM' || out.outsideWriteError === 'EACCES',
    `expected a write denial, got ${JSON.stringify(out.outsideWriteError)}`,
  )
  assert.equal(existsSync(ownTarget), true)
  assert.equal(existsSync(outsideTarget), false)
})

test('preserves exact argv tokens, quotes, trailing backslashes, and Unicode through MXC', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const args = [
    'plain',
    'with space',
    'quote"inside',
    'a\\\\"b',
    'a"b\\',
    '\\"',
    '"quoted"',
    'trail\\',
    'C:\\path with space\\',
    '\\\\server\\share\\file name\\',
    '',
    'tab\tinside',
    'line1\nline2',
    'carriage\rreturn',
    '  leading and trailing  ',
    '--flag=value with space',
    'shell & | < > ^ % ! ( )',
    'unicode-测试',
    'emoji 😀 🧪',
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

test('preserves a deterministic pseudo-random argv corpus through MXC', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  let state = 0x12345678
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
  const alphabet = [
    'a', 'b', ' ', '\t', '"', '\\', '&', '|', '<', '>', '^', '%', '!',
    '(', ')', '=', ';', ',', '-', '.', '/', 'é', '测', '😀', '\n', '\r',
  ]
  const args = []
  for (let index = 0; index < 100; index += 1) {
    const length = next() % 10
    let token = ''
    for (let offset = 0; offset < length; offset += 1) {
      token += alphabet[next() % alphabet.length]
    }
    args.push(token)
  }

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

test('forwards environment strings exactly and rewrites only the container temp/profile variables', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const workspace = tempRoot(t)
  const customEnvironment = {
    'DSH_MXC_TEST_UNICODE_键': '值-中文-😀',
    DSH_MXC_TEST_LINES: 'line1\nline2\r\nline3',
    DSH_MXC_TEST_EQ: 'a=b=c==',
    DSH_MXC_TEST_QUOTES: 'say "hi" and \'bye\'',
    DSH_MXC_TEST_EMPTY: '',
    DSH_MXC_TEST_SPACES: '  leading and trailing  ',
    DSH_MXC_TEST_TRAIL: 'end\\',
    DSH_MXC_TEST_PERCENT: '%PATH%',
    TEMP: 'C:\\caller-temp-ignored',
    TMP: 'C:\\caller-tmp-ignored',
  }
  const keys = Object.keys(customEnvironment)
  const script = `
const out = {};
for (const key of process.argv.slice(1)) out[key] = process.env[key];
out.__TEMP = process.env.TEMP;
out.__TMP = process.env.TMP;
out.__LOCALAPPDATA = process.env.LOCALAPPDATA;
console.log(JSON.stringify(out));
`
  const result = await runRunner({
    policy: policyFor('read-only', workspace),
    cwd: workspace,
    env: { ...process.env, ...customEnvironment },
    argv: [process.execPath, '-e', script, ...keys],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  const out = JSON.parse(result.stdout.trim())
  for (const key of keys) {
    if (key === 'TEMP' || key === 'TMP') {
      assert.notEqual(out[key], customEnvironment[key])
      assert.match(out[key], /Packages\\sandbox\./iu)
    } else {
      assert.equal(out[key], customEnvironment[key], key)
    }
  }
  assert.equal(out.__TEMP, out.TEMP)
  assert.equal(out.__TMP, out.TMP)
  assert.notEqual(out.__TEMP, customEnvironment.TEMP)
  assert.notEqual(out.__TMP, customEnvironment.TMP)
  assert.match(out.__TEMP, /Packages\\sandbox\./iu)
  assert.match(out.__TMP, /Packages\\sandbox\./iu)
  assert.match(out.__LOCALAPPDATA, /Packages\\sandbox\./iu)
})

test('uses and retains a configured per-session temp directory in normal mode', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const sessionTemp = join(root, 'session-temp')
  mkdirSync(workspace)
  mkdirSync(sessionTemp)
  const deniedFile = join(workspace, 'still-read-only.txt')

  const probe = `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const out = {
  temp: process.env.TEMP,
  tmp: process.env.TMP,
  tmpdir: process.env.TMPDIR,
  localAppData: process.env.LOCALAPPDATA,
  marker: process.env.DSH_MXC_SESSION_TEMP,
  custom: process.env.DSH_MXC_KEEP,
};
const tempFile = path.join(out.temp, 'normal-probe.txt');
fs.writeFileSync(tempFile, 'normal-temp-data');
out.tempFile = tempFile;
try {
  fs.writeFileSync(process.argv[1], 'read-only-violation');
  out.workspaceWrite = 'allowed';
} catch (error) {
  out.workspaceWrite = error.code || error.message;
}
const childScript = "const fs=require('node:fs'); const path=require('node:path'); const file=path.join(process.env.TEMP,'child-probe.txt'); fs.writeFileSync(file,'child-data'); console.log(JSON.stringify({temp:process.env.TEMP,tmp:process.env.TMP,tmpdir:process.env.TMPDIR,file}));";
const child = spawnSync(process.execPath, ['-e', childScript], { encoding: 'utf8', env: process.env, windowsHide: true });
out.childStatus = child.status;
out.child = child.stdout.trim();
console.log(JSON.stringify(out));
`
  const policy = { ...policyFor('read-only', workspace), sessionTempDir: sessionTemp }
  const argv = [process.execPath, '-e', probe, deniedFile]
  const environment = { ...process.env, DSH_MXC_KEEP: 'keep-me' }

  const first = await runRunner({ policy, argv, cwd: workspace, env: environment })
  assert.equal(first.code, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`)
  const out = JSON.parse(first.stdout.trim())
  assert.equal(out.temp, sessionTemp)
  assert.equal(out.tmp, sessionTemp)
  assert.equal(out.tmpdir, sessionTemp)
  assert.equal(out.marker, sessionTemp)
  assert.equal(out.custom, 'keep-me')
  assert.match(out.localAppData, /Packages\\sandbox\./iu)
  assert.notEqual(out.workspaceWrite, 'allowed')
  assert.equal(existsSync(deniedFile), false)
  assert.equal(out.tempFile, join(sessionTemp, 'normal-probe.txt'))
  assert.equal(readFileSync(out.tempFile, 'utf8'), 'normal-temp-data')

  const child = JSON.parse(out.child)
  assert.equal(out.childStatus, 0)
  assert.equal(child.temp, sessionTemp)
  assert.equal(child.tmp, sessionTemp)
  assert.equal(child.tmpdir, sessionTemp)
  assert.equal(child.file, join(sessionTemp, 'child-probe.txt'))
  assert.equal(readFileSync(child.file, 'utf8'), 'child-data')

  const second = await runRunner({ policy, argv, cwd: workspace, env: environment })
  assert.equal(second.code, 0, `stdout:\n${second.stdout}\nstderr:\n${second.stderr}`)
  assert.equal(JSON.parse(second.stdout.trim()).temp, sessionTemp)
  assert.equal(readFileSync(out.tempFile, 'utf8'), 'normal-temp-data')
  assert.equal(readFileSync(child.file, 'utf8'), 'child-data')
  assert.equal(existsSync(sessionTemp), true, 'persistent session temp directory must remain after exit')
})

test('preserves exit codes and startup-failure classification through the session-temp wrapper', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const sessionTemp = join(root, 'session-temp')
  mkdirSync(workspace)
  mkdirSync(sessionTemp)
  const policy = { ...policyFor('read-only', workspace), sessionTempDir: sessionTemp }

  for (const exitCode of [0, 7, 127]) {
    const result = await runRunner({
      policy,
      argv: [process.execPath, '-e', `process.exit(${exitCode})`],
      cwd: workspace,
    })
    assert.equal(result.code, exitCode, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
    assert.equal(result.stderr, '')
  }

  for (const exitCode of [0xC0000142, -1, 0x100000007]) {
    const direct = spawnSync(process.execPath, ['-e', `process.exit(${exitCode})`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    })
    const result = await runRunner({
      policy,
      argv: [process.execPath, '-e', `process.exit(${exitCode})`],
      cwd: workspace,
    })
    assert.equal(direct.error, undefined)
    assert.notEqual(direct.status, null)
    assert.equal(
      result.code,
      direct.status,
      `wrapped runner and direct child must agree for ${exitCode}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    )
    if (exitCode === 0xC0000142) {
      assert.match(result.stderr, /STATUS_DLL_INIT_FAILED \(0xC0000142\)/u)
      assert.equal(result.stderr.includes('mxc-runner:'), false)
    } else {
      assert.equal(stderrForAssertions(result.stderr), '')
    }
  }

  const missing = await runRunner({
    policy,
    argv: [join(root, 'missing-target.exe')],
    cwd: workspace,
  })
  assert.equal(missing.code, 127, `stdout:\n${missing.stdout}\nstderr:\n${missing.stderr}`)
  assert.match(missing.stderr, /^mxc-runner: exec bridge: /mu)
})

test('forwards stdin through the normal-mode session-temp wrapper', {
  skip: windowsSkip || wxcSkip,
}, t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const sessionTemp = join(root, 'session-temp')
  mkdirSync(workspace)
  mkdirSync(sessionTemp)
  const policy = { ...policyFor('read-only', workspace), sessionTempDir: sessionTemp }
  const target = "let data=''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => { data += chunk; }); process.stdin.on('end', () => { process.stdout.write('stdin:' + data); });"
  const result = spawnSync(
    process.execPath,
    [runner, '--policy', encodeRunnerPolicy(policy), '--', process.execPath, '-e', target],
    {
      cwd: workspace,
      env: process.env,
      input: 'stdin-data-through-wrapper',
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    },
  )
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.equal(result.stdout, 'stdin:stdin-data-through-wrapper')
  assert.equal(result.stderr, '')
})

test('starts a Node workload from the PTC-minimal environment using the provider Host LOCALAPPDATA', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspace = join(root, 'workspace')
  const hostLocal = join(root, 'host-local')
  mkdirSync(workspace)
  mkdirSync(hostLocal)
  const minimalEnvironment = {}
  for (const [key, value] of Object.entries({
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT,
    WINDIR: process.env.windir ?? process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  })) {
    if (typeof value === 'string') minimalEnvironment[key] = value
  }
  const script = `
const out = {
  localAppData: process.env.LOCALAPPDATA,
  temp: process.env.TEMP,
  tmp: process.env.TMP,
  marker: process.env.DSH_MXC_PTC_MARKER,
};
console.log(JSON.stringify(out));
`
  const result = await runRunner({
    policy: { ...policyFor('read-only', workspace), hostLocalAppData: hostLocal },
    cwd: workspace,
    env: minimalEnvironment,
    argv: [process.execPath, '-e', script],
  })
  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.equal(stderrForAssertions(result.stderr), '')
  const out = JSON.parse(result.stdout.trim())
  assert.match(out.localAppData, /Packages\\sandbox\./iu)
  assert.match(out.temp, /Packages\\sandbox\./iu)
  assert.match(out.tmp, /Packages\\sandbox\./iu)
  assert.equal(out.marker, undefined)
})

test('runs three concurrent workloads with distinct profiles and workspace isolation', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = tempRoot(t)
  const workspaces = [join(root, 'read-only'), join(root, 'write-one'), join(root, 'write-two')]
  for (let index = 0; index < workspaces.length; index += 1) {
    mkdirSync(workspaces[index])
    writeFileSync(join(workspaces[index], 'marker.txt'), `marker-${index}`)
  }
  const probe = `
const fs = require('node:fs');
const path = require('node:path');
const [indexRaw, ...workspaces] = process.argv.slice(1);
const index = Number(indexRaw);
const self = workspaces[index];
const other = workspaces[(index + 1) % workspaces.length];
const out = {};
const write = (name, file) => { try { fs.writeFileSync(file, 'ok'); out[name] = 'ok'; } catch (error) { out[name + 'Error'] = error.code || error.message; } };
const read = (name, file) => { try { out[name] = fs.readFileSync(file, 'utf8'); } catch (error) { out[name + 'Error'] = error.code || error.message; } };
write('selfWrite', path.join(self, 'own.txt'));
write('otherWrite', path.join(other, 'cross.txt'));
read('otherRead', path.join(other, 'marker.txt'));
out.tempDir = process.env.TEMP;
out.localAppData = process.env.LOCALAPPDATA;
setTimeout(() => console.log(JSON.stringify(out)), 600);
`
  const results = await Promise.all(workspaces.map((workspace, index) => runRunner({
    policy: index === 0 ? policyFor('read-only', workspace) : policyFor('workspace-write', workspace),
    cwd: workspace,
    argv: [process.execPath, '-e', probe, String(index), ...workspaces],
  })))
  const profiles = new Set()
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index]
    assert.equal(result.code, 0, `workload ${index}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
    assert.equal(stderrForAssertions(result.stderr), '')
    const out = JSON.parse(result.stdout.trim())
    if (index === 0) {
      assert.equal(out.selfWrite, undefined)
      assert.ok(out.selfWriteError === 'EPERM' || out.selfWriteError === 'EACCES')
    } else {
      assert.equal(out.selfWrite, 'ok')
      assert.equal(existsSync(join(workspaces[index], 'own.txt')), true)
    }
    assert.equal(out.otherWrite, undefined)
    assert.ok(out.otherWriteError === 'EPERM' || out.otherWriteError === 'EACCES')
    assert.equal(out.otherRead, `marker-${(index + 1) % workspaces.length}`)
    assert.match(out.tempDir, /Packages\\sandbox\.[^\\]+\\AC\\Temp$/iu)
    const profile = out.tempDir.match(/Packages\\sandbox\.([^\\]+)/iu)?.[0]
    assert.ok(profile, `expected a sandbox profile in ${out.tempDir}`)
    profiles.add(profile.toLowerCase())
    assert.equal(existsSync(out.tempDir), false, 'concurrent container temp should be cleaned up')
    assert.equal(existsSync(out.localAppData), false, 'concurrent container profile should be cleaned up')
  }
  for (const workspace of workspaces) {
    assert.equal(existsSync(join(workspace, 'cross.txt')), false)
  }
  assert.equal(profiles.size, 3, 'each concurrent workload should receive a distinct profile')
})

test('cleans up the workload and profile when the runner is terminated directly', {
  skip: windowsSkip || wxcSkip,
}, async t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-mxc-runner-kill-')))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const heartbeat = join(workspace, 'heartbeat.json')
  const encoded = encodeRunnerPolicy(policyFor('workspace-write', workspace))
  const workloadScript = `
const fs = require('node:fs');
const path = require('node:path');
const out = process.argv[1];
const tempFile = path.join(process.env.TEMP, 'mxc-kill-probe.txt');
fs.writeFileSync(tempFile, 'temp-data');
const write = () => fs.writeFileSync(out, JSON.stringify({
  at: Date.now(),
  tempDir: process.env.TEMP,
  localAppData: process.env.LOCALAPPDATA,
  tempFile,
}));
write();
setInterval(write, 100);
`
  let stdout = ''
  let stderr = ''
  let child
  let exitInfo
  child = spawn(process.execPath, [
    runner,
    '--policy',
    encoded,
    '--',
    process.execPath,
    '-e',
    workloadScript,
    heartbeat,
  ], {
    cwd: workspace,
    env: process.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    stdout += chunk
  })
  child.stderr.on('data', chunk => {
    stderr += chunk
  })
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runner did not exit in time')), 15000)
    child.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      exitInfo = { code, signal }
      resolve(exitInfo)
    })
  })
  t.after(async () => {
    if (exitInfo === undefined) {
      try {
        child.kill()
      } catch {
        // Best-effort teardown; the root cleanup below still runs.
      }
      await Promise.race([exited.catch(() => undefined), delay(5000)])
    }
    rmSync(root, { recursive: true, force: true })
  })

  const readHeartbeat = () => {
    try {
      return JSON.parse(readFileSync(heartbeat, 'utf8'))
    } catch {
      return undefined
    }
  }
  try {
    await waitFor(() => readHeartbeat() !== undefined, 15000, 'workload heartbeat did not appear')
    const initial = readHeartbeat()
    await waitFor(
      () => {
        const current = readHeartbeat()
        return current !== undefined && current.at > initial.at
      },
      10000,
      'workload heartbeat did not advance',
    )
    const beforeKill = readHeartbeat()
    assert.equal(existsSync(beforeKill.tempDir), true, 'container temp should exist while the workload runs')
    assert.equal(existsSync(beforeKill.localAppData), true, 'container profile should exist while the workload runs')
    assert.equal(existsSync(beforeKill.tempFile), true, 'workload temp file should exist while it runs')

    child.kill()
    const exit = await exited
    assert.ok(
      exit.signal !== null || exit.code !== 0,
      `runner should be terminated by the kill, got code=${exit.code} signal=${exit.signal}`,
    )
    const lastHeartbeat = readHeartbeat()
    await delay(800)
    assert.equal(readHeartbeat()?.at, lastHeartbeat?.at, 'workload heartbeat must stop after the runner is killed')
    await waitFor(
      () => !existsSync(beforeKill.tempDir)
        && !existsSync(beforeKill.localAppData)
        && !existsSync(beforeKill.tempFile),
      5000,
      'container profile and temp files must be cleaned up after a direct runner kill',
    )
  } catch (error) {
    throw new Error(`${error.message}\nstdout:\n${stdout}\nstderr:\n${stderr}`)
  }
})

test('allows egress, ingress, and host loopback per the approved network mapping', {
  skip: windowsSkip || wxcSkip,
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

test('runs cmd.exe through the normal-mode runner', {
  skip: windowsSkip || wxcSkip,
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
  skip: windowsSkip || wxcSkip || (pwsh === undefined && 'pwsh.exe was not found'),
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
