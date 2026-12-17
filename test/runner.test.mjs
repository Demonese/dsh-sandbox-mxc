import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const runner = fileURLToPath(new URL('../runner.js', import.meta.url))

test('runner refuses to start a workload until MXC is implemented', () => {
  const result = spawnSync(
    process.execPath,
    [runner, '--mode', 'read-only', '--workspace', process.cwd(), '--', process.execPath, '-e', 'process.exit(0)'],
    { encoding: 'utf8', windowsHide: true },
  )
  assert.equal(result.status, 127)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /^mxc-runner: /m)
  assert.match(result.stderr, /skeleton runner is not implemented/)
})
