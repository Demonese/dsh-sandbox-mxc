/**
 * Test-only BaseContainer host detection.
 *
 * Kept independent of `src/t1.js` so a broken guard cannot cause the MXC
 * integration tests to skip instead of failing. Integration tests skip only
 * when the local machine truly does not offer the supported BaseContainer tier
 * with the approved loopback and default-deny UI capabilities. The required UI
 * field names are duplicated here deliberately.
 */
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

export async function checkMxcHost() {
  if (process.platform !== 'win32') {
    return { available: false, reason: 'MXC BaseContainer is Windows-only' }
  }
  let sdk
  try {
    sdk = await import('@microsoft/mxc-sdk/v1')
  } catch (error) {
    return { available: false, reason: `MXC SDK is unavailable: ${error?.message ?? String(error)}` }
  }
  try {
    const support = sdk.getPlatformSupport()
    if (support?.isSupported !== true) {
      return { available: false, reason: 'MXC reports this host as unsupported' }
    }
    if (!Array.isArray(support.availableMethods) || !support.availableMethods.includes('processcontainer')) {
      return { available: false, reason: 'MXC does not list processcontainer' }
    }
    if (support.isolationTier !== 'base-container') {
      return {
        available: false,
        reason: `MXC isolation tier is ${JSON.stringify(support.isolationTier)}, not base-container`,
      }
    }
    if (support.uiCapabilities === null || typeof support.uiCapabilities !== 'object') {
      return { available: false, reason: 'MXC host did not report UI restriction capabilities' }
    }
    for (const capability of UI_CAPABILITIES) {
      if (support.uiCapabilities[capability] !== true) {
        return { available: false, reason: `MXC host cannot enforce required UI restriction ${capability}` }
      }
    }
    const backends = sdk.getAvailableBackends()
    const processContainers = Array.isArray(backends)
      ? backends.filter(entry => entry?.backend === 'processcontainer')
      : []
    if (processContainers.length === 0) {
      return { available: false, reason: 'MXC does not offer the processcontainer backend' }
    }
    for (const processContainer of processContainers) {
      if (processContainer?.tier !== 'base-container') {
        return {
          available: false,
          reason: `MXC processcontainer tier is ${JSON.stringify(processContainer?.tier)}, not base-container`,
        }
      }
      if (!Array.isArray(processContainer.capabilities)
        || !processContainer.capabilities.includes('ingressHostLoopbackAllow')) {
        return {
          available: false,
          reason: 'MXC processcontainer lacks ingressHostLoopbackAllow',
        }
      }
    }
    return { available: true, reason: 'BaseContainer host available' }
  } catch (error) {
    return { available: false, reason: `MXC host probe failed: ${error?.message ?? String(error)}` }
  }
}
