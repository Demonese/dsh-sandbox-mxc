import assert from 'node:assert/strict'
import test from 'node:test'
import { parseRunnerArguments, RunnerInvocationError } from '../src/runner-cli.js'
import {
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
    { ...readOnly(), mode: 'danger-full-access' },
    { ...readOnly(), workspaceRoot: 'relative' },
    { ...readOnly(), workspaceRoot: '\\rooted' },
    { ...readOnly(), workspaceRoot: 'C:\\bad\0root' },
    { ...readOnly(), readwritePaths: undefined },
    { ...readOnly(), readonlyPaths: 'C:\\' },
    { ...readOnly(), readonlyPaths: ['relative'] },
    { ...readOnly(), readonlyPaths: [null] },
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

test('rejects volume-root write grants, including UNC share roots', () => {
  for (const root of ['C:\\', 'D:/', '\\\\server\\share', '\\\\server\\share\\']) {
    assert.throws(() => validateRunnerPolicy({
      ...workspaceWrite(),
      workspaceRoot: root,
      readwritePaths: [root],
    }), /volume-root readwrite path/u)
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
  assert.throws(() => decodeRunnerPolicy(''), /empty/u)
  assert.throws(() => decodeRunnerPolicy(Buffer.from('{"version":1}').toString('base64url')), /unsupported|must be/u)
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
