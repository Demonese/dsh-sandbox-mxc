import assert from 'node:assert/strict'
import test from 'node:test'
import { parseRunnerArguments, RunnerInvocationError } from '../src/runner-cli.js'
import {
  MAX_POLICY_ENCODED_CHARS,
  MAX_POLICY_JSON_BYTES,
  POLICY_VERSION,
  decodeRunnerPolicy,
  encodeRunnerPolicy,
  validateRunnerPolicy,
} from '../src/runner-policy.js'

const readOnly = () => ({
  version: POLICY_VERSION,
  mode: 'read-only',
  workspaceRoot: 'C:\\work',
  readwritePaths: [],
  readonlyPaths: ['C:\\'],
})

const workspaceWrite = () => ({
  version: POLICY_VERSION,
  mode: 'workspace-write',
  workspaceRoot: 'C:\\work',
  readwritePaths: ['C:\\work', 'D:\\extra'],
  readonlyPaths: ['C:\\', 'D:\\'],
})

test('encodes and decodes valid policies without loss', () => {
  for (const payload of [readOnly(), workspaceWrite()]) {
    const encoded = encodeRunnerPolicy(payload)
    assert.match(encoded, /^[A-Za-z0-9_-]+$/u)
    assert.deepEqual(decodeRunnerPolicy(encoded), payload)
  }
})

test('carries the optional provider Host LOCALAPPDATA hint through validation and encoding', () => {
  const payload = {
    ...readOnly(),
    hostLocalAppData: 'C:\\Users\\tester\\AppData\\Local',
  }
  assert.deepEqual(validateRunnerPolicy(payload), payload)
  assert.deepEqual(decodeRunnerPolicy(encodeRunnerPolicy(payload)), payload)
})

test('rejects malformed provider Host LOCALAPPDATA hints', () => {
  for (const hostLocalAppData of [
    '',
    '   ',
    'relative',
    'C:relative',
    '\\\\server\\share\\local',
    'C:\\',
    null,
    7,
  ]) {
    assert.throws(() => validateRunnerPolicy({
      ...readOnly(),
      hostLocalAppData,
    }), /hostLocalAppData/u)
  }
})

test('carries the optional per-session temp directory through validation and encoding', () => {
  for (const base of [readOnly(), workspaceWrite()]) {
    const payload = {
      ...base,
      sessionTempDir: 'C:\\Users\\tester\\AppData\\Local\\dsh-sandbox-mxc\\sessions\\abc\\tmp',
    }
    assert.deepEqual(validateRunnerPolicy(payload), payload)
    assert.deepEqual(decodeRunnerPolicy(encodeRunnerPolicy(payload)), payload)
  }
})

test('rejects malformed per-session temp directories', () => {
  for (const sessionTempDir of [
    '',
    '   ',
    'relative',
    'C:relative',
    '\\\\server\\share\\tmp',
    'C:\\',
    null,
    7,
  ]) {
    assert.throws(() => validateRunnerPolicy({
      ...readOnly(),
      sessionTempDir,
    }), /sessionTempDir/u)
  }
})

test('normalizes duplicates and ignores unknown fields', () => {
  assert.deepEqual(validateRunnerPolicy({
    ...readOnly(),
    workspaceRoot: 'c:\\work',
    readonlyPaths: ['C:\\', 'c:/'],
    extraField: 'ignored',
  }), {
    ...readOnly(),
    workspaceRoot: 'c:\\work',
    readonlyPaths: ['C:\\'],
  })
})

test('rejects malformed payload shapes, modes, versions, and paths', () => {
  const invalid = [
    null,
    [],
    {},
    { ...readOnly(), version: 2 },
    { ...readOnly(), version: '1' },
    { ...readOnly(), version: undefined },
    { ...readOnly(), mode: 'danger-full-access' },
    { ...readOnly(), mode: undefined },
    { ...readOnly(), workspaceRoot: 'relative' },
    { ...readOnly(), workspaceRoot: '\\rooted' },
    { ...readOnly(), workspaceRoot: 'C:relative' },
    { ...readOnly(), workspaceRoot: 'C:\\bad\0root' },
    { ...readOnly(), workspaceRoot: '\\\\.\\pipe\\mxc-test' },
    { ...readOnly(), workspaceRoot: '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1' },
    { ...readOnly(), readwritePaths: undefined },
    { ...readOnly(), readonlyPaths: 'C:\\' },
    { ...readOnly(), readonlyPaths: ['relative'] },
    { ...readOnly(), readonlyPaths: [null] },
    { ...readOnly(), readonlyPaths: ['\\\\.\\pipe\\mxc-test'] },
    { ...workspaceWrite(), readwritePaths: undefined },
  ]
  for (const payload of invalid) {
    assert.throws(() => validateRunnerPolicy(payload))
  }
})

test('enforces the mode-specific readwrite invariants', () => {
  assert.throws(() => validateRunnerPolicy({
    ...readOnly(),
    readwritePaths: ['C:\\work'],
  }), /read-only runner policy must not carry readwritePaths/u)

  assert.throws(() => validateRunnerPolicy({
    ...workspaceWrite(),
    readwritePaths: [],
  }), /requires at least one readwrite path/u)

  assert.throws(() => validateRunnerPolicy({
    ...workspaceWrite(),
    workspaceRoot: 'C:\\other',
  }), /must grant readwrite access to workspaceRoot/u)
})

test('rejects local volume-root write grants', () => {
  for (const root of [
    'C:\\',
    'D:/',
    '\\\\?\\C:\\',
  ]) {
    assert.throws(() => validateRunnerPolicy({
      ...workspaceWrite(),
      workspaceRoot: root,
      readwritePaths: [root],
    }), /volume-root readwrite path/u)
  }
})

test('rejects UNC paths in workspaces and path arrays', () => {
  for (const unc of [
    '\\\\server\\share',
    '\\\\server\\share\\dir',
    '//server/share/dir',
    '\\\\?\\UNC\\server\\share\\dir',
    '\\\\?\\unc\\server\\share\\dir',
  ]) {
    assert.throws(() => validateRunnerPolicy({
      ...readOnly(),
      workspaceRoot: unc,
    }), /UNC and network paths are not supported/u)
    assert.throws(() => validateRunnerPolicy({
      ...workspaceWrite(),
      workspaceRoot: unc,
      readwritePaths: [unc],
    }), /UNC and network paths are not supported/u)
    assert.throws(() => validateRunnerPolicy({
      ...workspaceWrite(),
      readwritePaths: ['C:\\work', unc],
    }), /UNC and network paths are not supported/u)
    assert.throws(() => validateRunnerPolicy({
      ...readOnly(),
      readonlyPaths: ['C:\\', unc],
    }), /UNC and network paths are not supported/u)
  }
})

test('rejects payloads whose JSON exceeds the size cap', () => {
  const huge = {
    ...readOnly(),
    readonlyPaths: Array.from({ length: 500 }, (_, index) => `C:\\read-root-${String(index).padStart(4, '0')}-${'x'.repeat(40)}`),
  }
  assert.throws(() => encodeRunnerPolicy(huge), /maximum is/u)
  const oversizedEncoded = Buffer.from(JSON.stringify(huge), 'utf8').toString('base64url')
  assert.ok(Buffer.byteLength(JSON.stringify(huge), 'utf8') > MAX_POLICY_JSON_BYTES)
  assert.throws(() => decodeRunnerPolicy(oversizedEncoded), /too long|exceeds/u)
  assert.throws(() => decodeRunnerPolicy('not base64url!'), /base64url/u)
  assert.throws(() => decodeRunnerPolicy('abc='), /base64url/u)
  assert.throws(() => decodeRunnerPolicy(''), /empty/u)
  assert.throws(() => decodeRunnerPolicy(null), /empty/u)
  assert.throws(() => decodeRunnerPolicy(123), /empty/u)
  assert.throws(() => decodeRunnerPolicy(Buffer.from('{', 'utf8').toString('base64url')), /not valid JSON/u)
  assert.throws(() => decodeRunnerPolicy(Buffer.from('{"version":1}').toString('base64url')), /unsupported|must be/u)
})

test('rejects decoded payloads over the JSON cap when the encoded string still fits', () => {
  const baseJson = JSON.stringify(readOnly())
  const prefix = `${baseJson.slice(0, -1)},"pad":"`
  const suffix = '"}'
  const overhead = Buffer.byteLength(prefix, 'utf8') + Buffer.byteLength(suffix, 'utf8')
  const padding = MAX_POLICY_JSON_BYTES + 1 - overhead
  assert.ok(padding > 0)
  const json = `${prefix}${'x'.repeat(padding)}${suffix}`
  assert.equal(Buffer.byteLength(json, 'utf8'), MAX_POLICY_JSON_BYTES + 1)

  const encoded = Buffer.from(json, 'utf8').toString('base64url')
  assert.ok(encoded.length <= MAX_POLICY_ENCODED_CHARS, `encoded length ${encoded.length} must fit the early cap`)
  assert.throws(() => decodeRunnerPolicy(encoded), /JSON exceeds/u)
})

test('normalizes duplicate readwrite roots and compares workspace grants case-insensitively', () => {
  assert.deepEqual(validateRunnerPolicy({
    ...workspaceWrite(),
    workspaceRoot: 'C:\\Work',
    readwritePaths: ['c:/work', 'C:\\Work\\', 'D:\\Extra'],
    readonlyPaths: ['C:\\', 'c:/'],
  }), {
    version: POLICY_VERSION,
    mode: 'workspace-write',
    workspaceRoot: 'C:\\Work',
    readwritePaths: ['c:/work', 'D:\\Extra'],
    readonlyPaths: ['C:\\'],
  })
})

test('parses the exact runner invocation and leaves all caller tokens untouched', () => {
  assert.deepEqual(
    parseRunnerArguments(['--policy', 'abc', '--', 'cmd.exe', '/c', '--policy', '--', 'echo hi']),
    { encodedPolicy: 'abc', argv: ['cmd.exe', '/c', '--policy', '--', 'echo hi'] },
  )
  assert.throws(() => parseRunnerArguments([]), RunnerInvocationError)
  assert.throws(() => parseRunnerArguments(['--policy', 'abc']), RunnerInvocationError)
  assert.throws(() => parseRunnerArguments(['--mode', 'read-only', '--', 'cmd.exe']), RunnerInvocationError)
  assert.throws(() => parseRunnerArguments(['--policy', '', '--', 'cmd.exe']), RunnerInvocationError)
  assert.throws(() => parseRunnerArguments(['--policy', 'abc', 'cmd.exe']), RunnerInvocationError)
  assert.throws(() => parseRunnerArguments(['--policy', 'abc', '--']), RunnerInvocationError)
})

test('rejects malformed runner CLI value types and preserves empty caller tokens', () => {
  for (const args of [
    null,
    undefined,
    '--policy abc -- cmd.exe',
    ['--policy', 123, '--', 'cmd.exe'],
    ['--policy', null, '--', 'cmd.exe'],
    ['--policy', 'abc', '--', 'cmd.exe', 7],
    ['--policy', 'abc', '--', null],
  ]) {
    assert.throws(() => parseRunnerArguments(args), error => {
      assert.ok(error instanceof RunnerInvocationError)
      assert.equal(error.name, 'RunnerInvocationError')
      return true
    })
  }
  assert.deepEqual(
    parseRunnerArguments(['--policy', 'abc', '--', '']),
    { encodedPolicy: 'abc', argv: [''] },
  )

  const sparse = ['--policy', 'abc', '--', 'cmd.exe']
  sparse.length = 5
  assert.throws(() => parseRunnerArguments(sparse), /only strings/u)
})
