import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  addUncoveredReadRoot,
  canonicalizeExistingDirectory,
  dedupeWindowsPaths,
  enumerateExistingDriveRoots,
  isAbsoluteWindowsPath,
  isExistingWindowsDirectory,
  isUncWindowsPath,
  isWindowsPathCovered,
  isWindowsVolumeRoot,
  windowsPathKey,
} from '../src/paths.js'

test('accepts only fully qualified Windows paths', () => {
  for (const path of [
    'C:\\',
    'C:\\work',
    'C:/work',
    '\\\\server\\share\\dir',
    '//server/share/dir',
    '\\\\?\\C:\\work',
    '\\\\?\\UNC\\server\\share\\dir',
  ]) {
    assert.equal(isAbsoluteWindowsPath(path), true, path)
  }
  for (const path of [
    '',
    'relative',
    'C:foo',
    'C:',
    '\\foo',
    '/foo',
    'C:\\bad\0path',
    null,
    42,
  ]) {
    assert.equal(isAbsoluteWindowsPath(path), false, JSON.stringify(path))
  }
})

test('rejects Win32 device namespaces while keeping extended filesystem paths', () => {
  for (const path of [
    '\\\\.\\pipe\\mxc-test',
    '\\\\.\\C:\\',
    '\\\\.\\PhysicalDrive0',
    '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1',
    '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\',
    '\\\\?\\PIPE\\mxc-test',
    '\\\\?\\C:',
    '\\\\?\\C:relative',
    '\\\\?\\UNC\\server',
    '\\\\?\\Volume{12345678-1234-1234-1234-123456789abc}suffix',
  ]) {
    assert.equal(isAbsoluteWindowsPath(path), false, path)
  }
  for (const path of [
    '\\\\?\\C:\\',
    '\\\\?\\C:\\work',
    '\\\\?\\UNC\\server\\share\\',
    '\\\\?\\UNC\\server\\share\\dir',
    '\\\\?\\Volume{12345678-1234-1234-1234-123456789abc}\\',
  ]) {
    assert.equal(isAbsoluteWindowsPath(path), true, path)
  }
})

test('classifies ordinary and extended UNC paths separately from local drives', () => {
  for (const unc of [
    '\\\\server\\share',
    '\\\\server\\share\\dir',
    '//server/share/dir',
    '\\\\?\\UNC\\server\\share',
    '\\\\?\\UNC\\server\\share\\dir',
    '\\\\?\\unc\\server\\share\\dir',
    '\\\\?\\Unc\\server\\share',
  ]) {
    assert.equal(isUncWindowsPath(unc), true, unc)
  }
  for (const local of [
    'C:\\',
    'C:\\work',
    'C:/work',
    '\\\\?\\C:\\work',
    '\\\\?\\Volume{12345678-1234-1234-1234-123456789abc}\\',
    '\\\\.\\pipe\\mxc-test',
    'relative',
    null,
  ]) {
    assert.equal(isUncWindowsPath(local), false, JSON.stringify(local))
  }
})

test('identifies drive and UNC volume roots without treating subdirectories as roots', () => {
  assert.equal(isWindowsVolumeRoot('C:\\'), true)
  assert.equal(isWindowsVolumeRoot('c:/'), true)
  assert.equal(isWindowsVolumeRoot('C:/work/..'), true)
  assert.equal(isWindowsVolumeRoot('C:\\work'), false)
  assert.equal(isWindowsVolumeRoot('\\\\server\\share'), true)
  assert.equal(isWindowsVolumeRoot('\\\\server\\share\\'), true)
  assert.equal(isWindowsVolumeRoot('\\\\server\\share\\dir\\..'), true)
  assert.equal(isWindowsVolumeRoot('\\\\server\\share\\dir'), false)
  assert.equal(isWindowsVolumeRoot('\\\\?\\UNC\\server\\share'), true)
  assert.equal(isWindowsVolumeRoot('\\\\?\\UNC\\server\\share\\'), true)
  assert.equal(isWindowsVolumeRoot('\\\\?\\UNC\\server\\share\\dir\\..'), true)
  assert.equal(isWindowsVolumeRoot('\\\\?\\UNC\\server\\share\\dir'), false)
  assert.equal(isWindowsVolumeRoot('\\\\?\\unc\\server\\share'), true)
  assert.equal(isWindowsVolumeRoot('\\\\?\\unc\\server\\share\\dir'), false)
  assert.equal(isWindowsVolumeRoot('\\\\?\\C:\\'), true)
  assert.equal(isWindowsVolumeRoot('\\\\?\\C:\\work'), false)
  assert.equal(isWindowsVolumeRoot('\\foo'), false)
})

test('compares Windows paths case-insensitively with separator boundaries', () => {
  assert.equal(windowsPathKey('C:\\Work\\'), 'c:\\work')
  assert.equal(windowsPathKey('c:/work'), 'c:\\work')
  assert.equal(isWindowsPathCovered('C:\\', 'C:\\work'), true)
  assert.equal(isWindowsPathCovered('C:\\Work', 'c:\\work\\file.txt'), true)
  assert.equal(isWindowsPathCovered('C:\\Work', 'C:\\Work'), true)
  assert.equal(isWindowsPathCovered('C:\\Work', 'C:\\Worker'), false)
  assert.equal(isWindowsPathCovered('C:\\Work', 'D:\\Work'), false)
  assert.equal(isWindowsPathCovered('C:\\Work', 'C:/Work/../Other'), false)
  assert.equal(isWindowsPathCovered('C:\\Work', 'C:/Work/Sub/../Sub'), true)
  assert.equal(isWindowsPathCovered('C:\\Work', 'C:\\Work\\'), true)
  assert.equal(isWindowsPathCovered('\\\\server\\share\\', '\\\\server\\share\\dir'), true)
  assert.equal(isWindowsPathCovered('\\\\server\\share\\dir', '\\\\server\\share\\dir2'), false)
  assert.equal(isWindowsPathCovered('\\foo', '\\foo\\bar'), false)
})

test('deduplicates paths case-insensitively and preserves the first spelling', () => {
  assert.deepEqual(
    dedupeWindowsPaths(['C:\\Work', 'c:\\work\\', 'C:\\', 'D:\\Work', 'c:/']),
    ['C:\\Work', 'C:\\', 'D:\\Work'],
  )
  assert.deepEqual(
    dedupeWindowsPaths(['C:/Work/Sub/..', 'c:\\work', 'C:\\Work\\']),
    ['C:/Work/Sub/..'],
  )
  assert.throws(() => dedupeWindowsPaths(['C:\\ok', 'relative']), TypeError)
})

test('adds ambient read roots only when the existing set does not cover them', () => {
  assert.deepEqual(addUncoveredReadRoot(['C:\\'], 'C:\\work'), ['C:\\'])
  assert.deepEqual(addUncoveredReadRoot(['C:/Work'], 'C:\\Work\\Sub'), ['C:/Work'])
  assert.deepEqual(addUncoveredReadRoot(['C:\\'], '\\\\server\\share'), ['C:\\', '\\\\server\\share'])
  assert.deepEqual(addUncoveredReadRoot([], 'C:\\work'), ['C:\\work'])
  assert.throws(() => addUncoveredReadRoot(['C:\\'], '\\foo'), TypeError)
})

test('canonicalizes existing directories and rejects files, missing paths, and relative paths', {
  skip: process.platform !== 'win32' && 'Windows filesystem semantics required',
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-mxc-paths-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const physicalRoot = realpathSync.native(root)
  const child = join(physicalRoot, 'child')
  const file = join(physicalRoot, 'file.txt')
  mkdirSync(child)
  writeFileSync(file, 'x')

  assert.equal(canonicalizeExistingDirectory(root), physicalRoot)
  assert.equal(canonicalizeExistingDirectory(child), child)
  assert.equal(isExistingWindowsDirectory(physicalRoot), true)
  assert.equal(isExistingWindowsDirectory(file), false)
  assert.equal(isExistingWindowsDirectory(join(physicalRoot, 'missing')), false)
  assert.throws(() => canonicalizeExistingDirectory(file), /not a directory/)
  assert.throws(() => canonicalizeExistingDirectory(join(physicalRoot, 'missing')), /cannot resolve directory/)
  assert.throws(() => canonicalizeExistingDirectory('relative'), /absolute Windows directory/)
})

test('canonicalizes a junction to its physical directory', {
  skip: process.platform !== 'win32' && 'Windows junction semantics required',
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-mxc-paths-junction-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const physicalRoot = realpathSync.native(root)
  const target = join(physicalRoot, 'target')
  const link = join(physicalRoot, 'link')
  mkdirSync(target)
  try {
    symlinkSync(target, link, 'junction')
  } catch {
    t.skip('junction creation is not available in this environment')
    return
  }
  assert.equal(isExistingWindowsDirectory(link), true)
  assert.equal(canonicalizeExistingDirectory(link), target)
})

test('enumerates only existing drive roots on Windows', {
  skip: process.platform !== 'win32' && 'Windows drive enumeration required',
}, () => {
  const roots = enumerateExistingDriveRoots()
  assert.ok(roots.length > 0)
  for (const root of roots) {
    assert.match(root, /^[A-Z]:\\$/u)
    assert.equal(isWindowsVolumeRoot(root), true)
  }
  const systemDrive = process.env.SystemDrive
  if (typeof systemDrive === 'string' && systemDrive.length === 2) {
    assert.ok(roots.includes(`${systemDrive.toUpperCase()}\\`))
  }
})
