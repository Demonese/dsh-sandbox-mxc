import assert from 'node:assert/strict'
import test from 'node:test'
import { errorDetail } from '../src/errors.js'

test('normalizes string, object, and primitive error values into single-line details', () => {
  assert.equal(errorDetail('  first\n\tsecond  '), 'first second')
  assert.equal(errorDetail('   '), 'unknown error')
  assert.equal(errorDetail(''), 'unknown error')
  assert.equal(errorDetail(new Error('disk full\nwhile writing')), 'disk full while writing')
  assert.equal(errorDetail({ code: 'ENOSPC', message: 'disk full' }), 'ENOSPC: disk full')
  assert.equal(errorDetail({ code: 'E_DENIED', message: 'E_DENIED while opening' }), 'E_DENIED while opening')
  assert.equal(errorDetail({ code: 42, message: 'numeric code is ignored' }), 'numeric code is ignored')
  assert.equal(errorDetail({ message: 'message without code' }), 'message without code')

  for (const value of [undefined, null, 0, 42, false, true, Symbol('boom'), 123n]) {
    const detail = errorDetail(value)
    assert.equal(typeof detail, 'string')
    assert.ok(detail.length > 0, 'detail must be non-empty')
    assert.equal(/[\r\n]/u.test(detail), false, 'detail must be single-line')
  }
  assert.equal(errorDetail(undefined), 'undefined')
  assert.equal(errorDetail(null), 'null')
  assert.equal(errorDetail(42), '42')
})

test('bounds detail length with a deterministic ellipsis', () => {
  const long = 'a'.repeat(600)
  const bounded = errorDetail(long)
  assert.equal(bounded.length, 512)
  assert.equal(bounded, `${'a'.repeat(511)}…`)

  assert.equal(errorDetail('abcdef', 5), 'abcd…')
  assert.equal(errorDetail('abcde', 5), 'abcde')
  assert.equal(errorDetail('a\nb\nc', 5), 'a b c')
  assert.equal(errorDetail('a b c d e', 5), 'a b …')
})
