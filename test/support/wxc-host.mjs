/**
 * Test-only wxc-exec BaseContainer host detection.
 *
 * The executable path uses the same CPU-architecture resolver as the plugin
 * so arm64 hosts probe the arm64 binary. The detection checks remain
 * independent of `src/base-container.js` so a broken guard cannot cause the
 * integration tests to skip instead of failing. Integration tests skip only
 * when the local machine truly does not offer the supported BaseContainer tier
 * with the approved loopback and default-deny UI capabilities. The required UI
 * field names are duplicated here deliberately.
 */
import { spawnSync } from 'node:child_process'
import { resolveWxcExecutablePath } from '../../src/wxc-exec.js'

const UI_CAPABILITIES = [
  'canBlockClipboardRead',
  'canBlockClipboardWrite',
  'canBlockInputInjection',
  'canBlockInputMethodChanges',
  'canBlockExternalUiObjects',
  'canBlockGlobalUiNamespace',
  'canBlockDesktopSwitching',
  'canBlockLogoffOrShutdown',
  'canBlockSystemParameterChanges',
  'canBlockDisplaySettingsChanges',
]

export function checkWxcHost() {
  if (process.platform !== 'win32') {
    return { available: false, reason: 'wxc-exec is Windows-only' }
  }
  let executable
  try {
    executable = resolveWxcExecutablePath()
  } catch (error) {
    return { available: false, reason: error?.message ?? String(error) }
  }
  const result = spawnSync(executable, ['--probe'], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  })
  if (result.error !== undefined) {
    return { available: false, reason: `wxc-exec probe failed: ${result.error.message}` }
  }
  let support
  try {
    support = JSON.parse(result.stdout)
  } catch (error) {
    return { available: false, reason: `wxc-exec probe returned invalid JSON: ${error?.message ?? String(error)}` }
  }
  if (result.status !== 0) {
    return { available: false, reason: `wxc-exec probe exited with ${String(result.status)}` }
  }
  try {
    if (support?.error !== undefined && support?.error !== null && support?.error !== '') {
      return { available: false, reason: `wxc-exec probe reported: ${JSON.stringify(support.error)}` }
    }
    if (support?.tier !== 'base-container') {
      return {
        available: false,
        reason: `wxc-exec reported isolation tier ${JSON.stringify(support?.tier)}, not base-container`,
      }
    }
    if (support.needsDaclAugmentation !== false) {
      return { available: false, reason: 'wxc-exec requires DACL augmentation' }
    }
    if (support.probes?.baseContainerApiPresent !== true) {
      return { available: false, reason: 'wxc-exec reports no BaseContainer API' }
    }
    if (support.probes?.baseContainerSupportsIngressHostLoopbackAllow !== true) {
      return { available: false, reason: 'wxc-exec reports no ingressHostLoopbackAllow support' }
    }
    if (support.probes?.uiCapabilities === null || typeof support.probes?.uiCapabilities !== 'object') {
      return { available: false, reason: 'wxc-exec probe did not report UI restriction capabilities' }
    }
    for (const capability of UI_CAPABILITIES) {
      if (support.probes.uiCapabilities[capability] !== true) {
        return { available: false, reason: `wxc-exec cannot enforce required UI restriction ${capability}` }
      }
    }
    return { available: true, reason: 'wxc-exec BaseContainer host available' }
  } catch (error) {
    return { available: false, reason: `wxc-exec probe validation failed: ${error?.message ?? String(error)}` }
  }
}
