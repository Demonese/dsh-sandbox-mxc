import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { windowsPathKey } from '../src/paths.js'
import {
  SESSION_TEMP_ENV,
  SESSION_TEMP_KEY_LENGTH,
  assertSessionTempOutsideWorkspace,
  ensureSessionTempDirectory,
  resolveSessionTempRoot,
  sessionTempKey,
  sessionTempPath,
  setEnvironmentVariable,
  withSessionTempEnvironment,
} from '../src/session-temp.js'

const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'

test('disables session temp for empty roots and validates configured roots', () => {
  for (const value of [undefined, null, '', '   ']) {
    assert.equal(resolveSessionTempRoot(value), undefined)
  }
  assert.equal(resolveSessionTempRoot('  C:\\Temp\\dsh-mxc\\sessions\\  '), 'C:\\Temp\\dsh-mxc\\sessions')
  for (const value of ['relative', 'C:relative', '\\\\server\\share\\sessions', '//server/share/sessions', 'C:\\', 7, {}]) {
    assert.throws(() => resolveSessionTempRoot(value), /sessionTempRoot/u)
  }
})

test('derives deterministic session keys without using the session id as a path', () => {
  const first = sessionTempKey('session-one')
  assert.match(first, /^[0-9a-f]+$/u)
  assert.equal(first.length, SESSION_TEMP_KEY_LENGTH)
  assert.equal(sessionTempKey('session-one'), first)
  assert.notEqual(sessionTempKey('session-two'), first)
  assert.equal(sessionTempPath('C:\\Temp\\sessions', 'session-one').endsWith(`\\${first}\\tmp`), true)
  for (const sessionId of ['', null, 7, {}]) {
    assert.throws(() => sessionTempKey(sessionId), /sessionId/u)
  }
})

test('creates one physical persistent temp directory per session and keeps its files', {
  skip: windowsSkip,
}, t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-mxc-session-temp-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const configRoot = join(root, 'session data')
  const physicalRoot = join(root, 'session data')
  const first = ensureSessionTempDirectory(configRoot, 'session-one')
  const expected = join(physicalRoot, sessionTempKey('session-one'), 'tmp')
  assert.equal(windowsPathKey(first), windowsPathKey(expected))
  assert.equal(existsSync(first), true)

  const marker = join(first, 'persisted.txt')
  writeFileSync(marker, 'persistent-data')
  assert.equal(ensureSessionTempDirectory(configRoot, 'session-one'), first)
  assert.equal(existsSync(marker), true)

  const second = ensureSessionTempDirectory(configRoot, 'session-two')
  assert.equal(existsSync(second), true)
  assert.notEqual(windowsPathKey(second), windowsPathKey(first))
  assert.equal(existsSync(join(second, 'persisted.txt')), false)
})

test('rejects a session temp directory redirected by a pre-created junction', {
  skip: windowsSkip,
}, t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-mxc-session-temp-link-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const configRoot = join(root, 'sessions')
  const sessionRoot = join(configRoot, sessionTempKey('redirected-session'))
  const decoy = join(root, 'decoy')
  mkdirSync(sessionRoot, { recursive: true })
  mkdirSync(decoy)
  try {
    symlinkSync(decoy, join(sessionRoot, 'tmp'), 'junction')
  } catch {
    t.skip('junctions are unavailable in this environment')
    return
  }
  assert.throws(
    () => ensureSessionTempDirectory(configRoot, 'redirected-session'),
    /redirected path|cannot create session temp directory/u,
  )
  assert.equal(existsSync(join(decoy, 'tmp')), false)
})

test('rejects non-directory roots and session temp directories overlapping the workspace', {
  skip: windowsSkip,
}, t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-mxc-session-temp-root-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'not-a-directory')
  writeFileSync(file, 'file')
  assert.throws(() => ensureSessionTempDirectory(file, 'session-one'), /session temp root/u)
  assert.throws(() => assertSessionTempOutsideWorkspace('C:\\work\\tmp', 'C:\\work'), /must not overlap/u)
  assert.throws(() => assertSessionTempOutsideWorkspace('C:\\work', 'C:\\work\\tmp'), /must not overlap/u)
  assert.throws(() => assertSessionTempOutsideWorkspace('c:\\work', 'C:\\work'), /must not overlap/u)
  assert.doesNotThrow(() => assertSessionTempOutsideWorkspace('C:\\persist\\tmp', 'C:\\work'))
  assert.doesNotThrow(() => assertSessionTempOutsideWorkspace('C:\\work2\\tmp', 'C:\\work'))
})

test('overrides temp variables in a copied environment and preserves other values', () => {
  const tempDir = 'C:\\persist\\session\\tmp'
  const source = {
    Temp: 'old-temp',
    TMP: 'old-tmp',
    TmpDir: 'old-tmpdir',
    PATH: 'C:\\Windows',
    CUSTOM: 'value',
    MISSING: undefined,
  }
  const environment = withSessionTempEnvironment(source, tempDir)
  assert.deepEqual(environment, {
    PATH: 'C:\\Windows',
    CUSTOM: 'value',
    TEMP: tempDir,
    TMP: tempDir,
    TMPDIR: tempDir,
  })
  assert.equal(source.Temp, 'old-temp')
  assert.equal(SESSION_TEMP_ENV, 'DSH_MXC_SESSION_TEMP')
  assert.throws(() => withSessionTempEnvironment(source, ''), /session temp directory/u)
  assert.throws(() => withSessionTempEnvironment(null, tempDir), /environment/u)

  const mutable = { Temp: 'old', PATH: 'C:\\Windows' }
  setEnvironmentVariable(mutable, 'TEMP', 'new')
  assert.deepEqual(mutable, { PATH: 'C:\\Windows', TEMP: 'new' })
})
