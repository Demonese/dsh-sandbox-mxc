/**
 * Preload hook for fake-SDK child processes. It only redirects the MXC v1
 * module specifier; every other import resolves normally.
 */
import { registerHooks } from 'node:module'

const fakeSdkUrl = new URL(
  process.env.DSH_MXC_FAKE_MODULE === 'missing'
    ? './fake-mxc-sdk-missing.mjs'
    : './fake-mxc-sdk.mjs',
  import.meta.url,
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@microsoft/mxc-sdk/v1') {
      return { url: fakeSdkUrl, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
