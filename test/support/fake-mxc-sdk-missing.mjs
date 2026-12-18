/**
 * Test-only MXC stub that omits `spawnWithExtendedOptions`, so
 * `loadMxcSdk()` must reject it as an incomplete BaseContainer API.
 */
export function getPlatformSupport() {
  return {
    isSupported: true,
    availableMethods: ['processcontainer'],
    isolationTier: 'base-container',
  }
}

export function getAvailableBackends() {
  return [
    {
      backend: 'processcontainer',
      tier: 'base-container',
      capabilities: ['ingressHostLoopbackAllow'],
    },
  ]
}

export function probe() {
  return {
    error: undefined,
    tier: 'base-container',
    needsDaclAugmentation: false,
    probes: {
      baseContainerApiPresent: true,
      baseContainerSupportsIngressHostLoopbackAllow: true,
    },
  }
}
