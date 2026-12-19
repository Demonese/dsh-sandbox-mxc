import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  deriveLocalAppData,
  readHostLocalAppData,
} from '../src/local-app-data.js'

const windowsSkip = process.platform !== 'win32' && 'Windows filesystem semantics required'

/** Create a temp root and return its physical spelling. */
function tempTree(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const physical = realpathSync.native(root)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return physical
}

test('readHostLocalAppData accepts a usable Host directory and ignores malformed values', {
  skip: windowsSkip,
}, t => {
  const root = tempTree(t, 'dsh-mxc-host-local-')
  const local = join(root, 'AppData', 'Local')
  mkdirSync(local, { recursive: true })

  assert.equal(readHostLocalAppData({ LOCALAPPDATA: local }), local)
  assert.equal(readHostLocalAppData({ localappdata: local }), local)

  for (const environment of [
    null,
    [],
    {},
    { LOCALAPPDATA: '' },
    { LOCALAPPDATA: '   ' },
    { LOCALAPPDATA: 'relative' },
    { LOCALAPPDATA: '\\\\server\\share\\local' },
    { LOCALAPPDATA: 'C:\\' },
    { LOCALAPPDATA: join(root, 'missing') },
    { LOCALAPPDATA: 7 },
  ]) {
    assert.equal(readHostLocalAppData(environment), undefined)
  }
})

test('deriveLocalAppData ignores TEMP/TMP as a LocalAppData source', {
  skip: windowsSkip,
}, t => {
  const root = tempTree(t, 'dsh-mxc-derive-ignored-')
  const decoy = join(root, 'AppData', 'Local', 'Temp')
  mkdirSync(decoy, { recursive: true })
  const missingHome = join(root, 'missing-home')
  const previousTemp = process.env.TEMP
  const previousTmp = process.env.TMP
  process.env.TEMP = decoy
  process.env.TMP = decoy
  try {
    assert.equal(deriveLocalAppData({ homeDirectory: missingHome }), undefined)
  } finally {
    if (previousTemp === undefined) delete process.env.TEMP
    else process.env.TEMP = previousTemp
    if (previousTmp === undefined) delete process.env.TMP
    else process.env.TMP = previousTmp
  }
})

test('deriveLocalAppData falls back to the known profile AppData directory', {
  skip: windowsSkip,
}, t => {
  const root = tempTree(t, 'dsh-mxc-derive-home-')
  const fakeHome = join(root, 'home')
  const local = join(fakeHome, 'AppData', 'Local')
  mkdirSync(local, { recursive: true })

  assert.equal(deriveLocalAppData({ homeDirectory: fakeHome }), local)
  assert.equal(deriveLocalAppData({ homeDirectory: join(root, 'missing-home') }), undefined)

  const realHome = homedir()
  const realLocal = join(realHome, 'AppData', 'Local')
  assert.equal(deriveLocalAppData(), readHostLocalAppData({ LOCALAPPDATA: realLocal }))
})
