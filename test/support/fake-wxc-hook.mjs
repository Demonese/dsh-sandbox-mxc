/**
 * Preload hook that redirects `src/wxc-exec.js` to the fake executor used by
 * provider and runner failure tests.
 */
import { registerHooks } from 'node:module'

const fakeUrl = new URL('./fake-wxc-exec.mjs', import.meta.url).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (typeof resolved?.url === 'string' && resolved.url.endsWith('/src/wxc-exec.js')) {
      return { url: fakeUrl, shortCircuit: true }
    }
    return resolved
  },
})