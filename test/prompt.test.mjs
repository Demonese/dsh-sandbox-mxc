import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import {
  MXC_SANDBOX_POLICY_CONTEXT,
  SANDBOX_POLICY_CONTEXT,
  WINDOWS_ONLY_PROCESS_GRANT_NOTE,
  alignSandboxPolicyContext,
  alignSandboxPolicyPrompt,
} from '../src/prompt.js'
import { findDshRuntimeRoot, registerDshPeers } from './support/dsh-runtime.mjs'

const runtimeRoot = findDshRuntimeRoot()
if (runtimeRoot !== undefined) registerDshPeers(runtimeRoot)

/**
 * Resolve a DSH host package entry from the test runtime root without adding
 * it to this repository's development dependencies.
 */
function resolveRuntimePackage(name) {
  if (runtimeRoot === undefined) return undefined
  try {
    const require = createRequire(join(runtimeRoot, 'package.json'))
    const packagePath = require.resolve(`${name}/package.json`)
    const manifest = JSON.parse(readFileSync(packagePath, 'utf8'))
    if (typeof manifest.main !== 'string') return undefined
    return pathToFileURL(join(dirname(packagePath), manifest.main)).href
  } catch {
    return undefined
  }
}
const systemPromptUrl = resolveRuntimePackage('@deepseek-ai/dsh-system-prompt')
const sessionProjectionUrl = resolveRuntimePackage('@deepseek-ai/dsh-session-projection')
const persistedSessionDataUrl = resolveRuntimePackage('@deepseek-ai/dsh-session-data-persisted')
const sandboxPolicyUrl = resolveRuntimePackage('@deepseek-ai/dsh-sandbox-policy')
const promptRuntimeSkip = systemPromptUrl === undefined
  || sessionProjectionUrl === undefined
  || persistedSessionDataUrl === undefined
  ? 'DSH system-prompt/session-projection packages are unavailable (set DSH_INSTALL_DIR)'
  : false

const WORKSPACE_WRITE_TEXT = 'Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: "/work". Additional writable directories: ["/extra"]. On Windows, these additional grants apply to file tools only, not sandboxed processes. Some platform temporary areas may also be writable.'
const ALIGNED_TEXT = 'Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: "/work". Additional writable directories: ["/extra"]. Some platform temporary areas may also be writable.'

test('removes the Windows-only process-grant sentence and renames only the rewritten context', () => {
  const assembly = {
    sections: [{ name: 'harness:identity', order: -1000, text: 'identity' }],
    variables: { cwd: '/work' },
    contexts: [
      { name: 'working-directory:current', text: 'Current working directory: "/work".', interpolate: false },
      { name: SANDBOX_POLICY_CONTEXT, text: WORKSPACE_WRITE_TEXT },
      { name: 'other', text: WINDOWS_ONLY_PROCESS_GRANT_NOTE.trim() },
    ],
  }
  const aligned = alignSandboxPolicyPrompt(assembly)
  assert.notEqual(aligned, assembly)
  assert.deepEqual(aligned.sections, assembly.sections)
  assert.deepEqual(aligned.variables, assembly.variables)
  assert.deepEqual(aligned.contexts, [
    assembly.contexts[0],
    { name: MXC_SANDBOX_POLICY_CONTEXT, text: ALIGNED_TEXT },
    assembly.contexts[2],
  ])
  assert.equal(assembly.contexts[1].name, SANDBOX_POLICY_CONTEXT)
  assert.equal(assembly.contexts[1].text, WORKSPACE_WRITE_TEXT)
})

test('leaves policy text without the Windows-only sentence and other assemblies untouched', () => {
  const readOnly = { name: SANDBOX_POLICY_CONTEXT, text: 'Current DSH file policy: read-only.' }
  const assembly = { sections: [], variables: {}, contexts: [readOnly] }
  assert.equal(alignSandboxPolicyPrompt(assembly), assembly)
  assert.equal(alignSandboxPolicyContext(readOnly), readOnly)
  const other = { name: 'other', text: WORKSPACE_WRITE_TEXT }
  assert.equal(alignSandboxPolicyContext(other), other)
})


test('matches the Windows-only note still present in the DSH sandbox-policy package', {
  skip: sandboxPolicyUrl === undefined ? 'DSH sandbox-policy package is unavailable (set DSH_INSTALL_DIR)' : false,
}, () => {
  const source = readFileSync(fileURLToPath(sandboxPolicyUrl), 'utf8')
  assert.equal(source.includes(WINDOWS_ONLY_PROCESS_GRANT_NOTE), true,
    'DSH changed the sandbox policy prompt; update src/prompt.js and its tests')
})
test('keeps the rewritten sandbox policy context through refreshContext', { skip: promptRuntimeSkip }, async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { default: SystemPrompt } = await import(systemPromptUrl)
  const { default: SessionProjectionRegistry } = await import(sessionProjectionUrl)
  const { default: PersistedSessionDataService } = await import(persistedSessionDataUrl)
  const { default: MxcSandboxProvider } = await import('../index.js')
  const ctx = new Context()
  try {
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.context({
      name: SANDBOX_POLICY_CONTEXT,
      order: ctx.systemPrompt.getContextOrder('SANDBOX_POLICY'),
      text: () => WORKSPACE_WRITE_TEXT,
      interpolate: false,
    })
    const fiber = ctx.plugin(MxcSandboxProvider)
    await fiber
    const accepted = await ctx.systemPrompt.assemble()
    assert.deepEqual(accepted.contexts, [
      { name: MXC_SANDBOX_POLICY_CONTEXT, text: ALIGNED_TEXT, interpolate: false },
    ])
    const refreshed = ctx.systemPrompt.refreshContext(accepted)
    assert.deepEqual(refreshed.contexts, accepted.contexts)
    await fiber.dispose()
    const afterUnload = await ctx.systemPrompt.assemble()
    assert.deepEqual(afterUnload.contexts, [
      { name: SANDBOX_POLICY_CONTEXT, text: WORKSPACE_WRITE_TEXT, interpolate: false },
    ])
  } finally {
    await ctx.fiber.dispose()
  }
})
