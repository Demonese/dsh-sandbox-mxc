/**
 * Test-only BaseContainer host detection.
 *
 * Kept independent of `src/t1.js` so a broken guard cannot cause the MXC
 * integration tests to skip instead of failing. Integration tests skip only
 * when the local machine truly does not offer the supported BaseContainer tier.
 */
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
    const backends = sdk.getAvailableBackends()
    const processContainer = Array.isArray(backends)
      ? backends.find(entry => entry?.backend === 'processcontainer')
      : undefined
    if (processContainer?.tier !== 'base-container') {
      return {
        available: false,
        reason: `MXC processcontainer tier is ${JSON.stringify(processContainer?.tier)}, not base-container`,
      }
    }
    return { available: true, reason: 'BaseContainer host available' }
  } catch (error) {
    return { available: false, reason: `MXC host probe failed: ${error?.message ?? String(error)}` }
  }
}
