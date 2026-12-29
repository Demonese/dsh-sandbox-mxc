/**
 * DSH bundle entry for the custom MXC sandbox provider.
 *
 * The default export is a Cordis plugin class that registers
 * {@link MxcSandboxProvider} as `ctx.sandbox` in place of
 * `@deepseek-ai/dsh-sandbox-local`. It waits for a still-bound previous
 * provider to release the service during live profile recomposition.
 */
export { default, MxcSandboxPlugin } from './src/plugin.js'
export { MxcSandboxProvider } from './src/provider.js'
