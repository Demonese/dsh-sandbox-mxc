/**
 * DSH bundle entry for the custom MXC sandbox provider.
 *
 * Exports `apply(ctx)`, which registers {@link MxcSandboxProvider} as
 * `ctx.sandbox` in place of `@deepseek-ai/dsh-sandbox-local` and waits for a
 * still-bound previous provider to release the service during live profile
 * recomposition.
 */
export { apply, Config } from './src/plugin.js'
export { MxcSandboxProvider } from './src/provider.js'
