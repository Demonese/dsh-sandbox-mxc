import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_WINDOWS_COMMAND_LINE_CHARS,
  toWindowsCommandLine,
} from '../src/win32-command.js'

test('serializes ordinary argv into one Windows command line', () => {
  assert.equal(
    toWindowsCommandLine(['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', 'echo', 'hi']),
    String.raw`C:\Windows\System32\cmd.exe /d /s /c echo hi`,
  )
})

test('quotes the program path and arguments that contain spaces or quotes', () => {
  assert.equal(
    toWindowsCommandLine(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-Command', 'Write-Output "hi"']),
    String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -Command "Write-Output \"hi\""`,
  )
})

test('quotes empty arguments and appends no cmd.exe wrapper', () => {
  const line = toWindowsCommandLine(['node.exe', '-e', 'process.argv', ''])
  assert.equal(line, String.raw`node.exe -e process.argv ""`)
  assert.equal(/(^|\s)(cmd(\.exe)?|\/c)(\s|$)/iu.test(line), false)
})

test('doubles trailing backslashes before a closing quote', () => {
  assert.equal(
    toWindowsCommandLine(['node.exe', 'C:\\Program Files\\']),
    String.raw`node.exe "C:\Program Files\\"`,
  )
  assert.equal(
    toWindowsCommandLine(['powershell.exe', '-Command', 'Get-ChildItem C:\\']),
    String.raw`powershell.exe -Command "Get-ChildItem C:\\"`,
  )
})

test('doubles backslashes before embedded quotes', () => {
  assert.equal(
    toWindowsCommandLine(['node.exe', 'a\\"b']),
    String.raw`node.exe "a\\\"b"`,
  )
  assert.equal(
    toWindowsCommandLine(['node.exe', 'a"b']),
    String.raw`node.exe "a\"b"`,
  )
  assert.equal(
    toWindowsCommandLine(['node.exe', '"']),
    String.raw`node.exe "\""`,
  )
  assert.equal(
    toWindowsCommandLine(['node.exe', 'a\\\\"b']),
    String.raw`node.exe "a\\\\\"b"`,
  )
  assert.equal(
    toWindowsCommandLine(['node.exe', 'a\\ b']),
    String.raw`node.exe "a\ b"`,
  )
  assert.equal(
    toWindowsCommandLine(['node.exe', '\\']),
    'node.exe \\',
  )
  assert.equal(
    toWindowsCommandLine(['node.exe', '\\\\']),
    String.raw`node.exe \\`,
  )
})

test('quotes tabs and newlines inside arguments', () => {
  assert.equal(toWindowsCommandLine(['node.exe', 'tab\there']), 'node.exe "tab\there"')
  assert.equal(toWindowsCommandLine(['node.exe', 'line1\nline2']), 'node.exe "line1\nline2"')
  assert.equal(toWindowsCommandLine(['node.exe', 'carriage\rreturn']), 'node.exe "carriage\rreturn"')
  assert.equal(toWindowsCommandLine(['node.exe', 'emoji 😀 pair']), 'node.exe "emoji 😀 pair"')
})

test('enforces the Windows command-line length limit', () => {
  const justFits = ['x', 'a'.repeat(MAX_WINDOWS_COMMAND_LINE_CHARS - 2)]
  assert.equal(toWindowsCommandLine(justFits).length, MAX_WINDOWS_COMMAND_LINE_CHARS)

  const tooLong = ['x', 'a'.repeat(MAX_WINDOWS_COMMAND_LINE_CHARS - 1)]
  assert.throws(() => toWindowsCommandLine(tooLong), RangeError)

  const surrogatePairs = ['x', '😀'.repeat(5)]
  assert.equal(toWindowsCommandLine(surrogatePairs).length, 12, 'limit and result count UTF-16 code units')
})

test('rejects malformed argv before any process could start', () => {
  assert.throws(() => toWindowsCommandLine([]), /non-empty array/u)
  assert.throws(() => toWindowsCommandLine(['']), /argv\[0\] must name an executable/u)
  assert.throws(() => toWindowsCommandLine(['node.exe', null]), /argv\[1\] must be a string/u)
  assert.throws(() => toWindowsCommandLine(['node.exe', 4]), /argv\[1\] must be a string/u)
  assert.throws(() => toWindowsCommandLine(['node.exe', Symbol('arg')]), /argv\[1\] must be a string/u)
  assert.throws(() => toWindowsCommandLine('node.exe'), /non-empty array/u)
  assert.throws(() => toWindowsCommandLine(['node.exe', 'a\0b']), /must not contain NUL/u)
  assert.throws(() => toWindowsCommandLine(['node.exe', 'ok', 'b\0c']), /argv\[2\] must not contain NUL/u)

  const sparse = new Array(2)
  sparse[0] = 'node.exe'
  assert.throws(() => toWindowsCommandLine(sparse), /argv\[1\] must be a string/u)
})

test('quotes shell metacharacters only as needed so the OS receives them literally', () => {
  assert.equal(
    toWindowsCommandLine(['node.exe', 'a&b', '%PATH%', '!x!', 'a|b', 'a<b>c', '(x)', '^y^']),
    'node.exe a&b %PATH% !x! a|b a<b>c (x) ^y^',
  )
  assert.equal(
    toWindowsCommandLine(['node.exe', 'a & b', '%PATH% "x"', '!x! \\']),
    String.raw`node.exe "a & b" "%PATH% \"x\"" "!x! \\"`,
  )
})
