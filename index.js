/**
 * DSH bundle entry for the custom MXC sandbox provider.
 *
 * The default export is a Cordis service class: it registers itself as
 * `ctx.sandbox` in place of `@deepseek-ai/dsh-sandbox-local`.
 */
export { default, MxcSandboxProvider } from './src/provider.js'
