/**
 * DSH Host plugin entry that mounts the MXC sandbox provider on `ctx.sandbox`.
 *
 * During a live profile recomposition (installing, upgrading, enabling or
 * re-enabling a bundle while DSH runs), the Loader concurrently disables the
 * previous `sandbox` row and activates this entry. Cordis removes the previous
 * provider's service binding only after that provider's fiber finishes
 * unloading, so constructing {@link MxcSandboxProvider} immediately can throw
 * `service "sandbox" has been registered at <LocalSandboxProvider>`.
 *
 * The plugin fiber stays active and waits for the previous binding to leave
 * the service store before instantiating the provider. On a cold start no
 * binding exists and the provider mounts immediately.
 */
import { MxcSandboxProvider } from './provider.js'
import { registerSupportStatusRoute } from './settings-route.js'

const SERVICE_NAME = 'sandbox'

/**
 * Mount the MXC sandbox provider on `ctx.sandbox`.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  // The settings route is optional: it registers only when the Web connection
  // service is mounted, so headless and ACP compositions keep the provider.
  registerSupportStatusRoute(ctx)
  // `strict: false` inspects the service store even while the previous
  // provider's fiber is still unloading and therefore no longer active.
  if (ctx.get(SERVICE_NAME, false) === undefined) {
    new MxcSandboxProvider(ctx)
    return
  }
  const release = ctx.on('internal/service', (name) => {
    if (name !== SERVICE_NAME || ctx.get(SERVICE_NAME, false) !== undefined) return
    release()
    new MxcSandboxProvider(ctx)
  })
}
