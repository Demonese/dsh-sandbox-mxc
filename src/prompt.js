/**
 * Model-facing sandbox policy prompt alignment.
 *
 * DSH's sandbox-policy plugin describes `additionalWritableRoots` as applying
 * only to file tools on Windows. This provider grants those roots to sandboxed
 * processes too, so the provider's prompt waterfall removes that Windows-only
 * sentence and gives the rewritten context a distinct name: DSH refreshes
 * registered contexts by name before each request, and a renamed context is no
 * longer replaced by the upstream provider.
 */

/** Name of the DSH sandbox policy runtime context. */
export const SANDBOX_POLICY_CONTEXT = 'sandbox:policy'

/** Name used only when this provider rewrites the DSH sandbox policy context. */
export const MXC_SANDBOX_POLICY_CONTEXT = 'sandbox:policy:mxc'

/** Windows-only process limitation DSH appends when workspace-write has extra roots. */
export const WINDOWS_ONLY_PROCESS_GRANT_NOTE =
  ' On Windows, these additional grants apply to file tools only, not sandboxed processes.'

/**
 * Rewrite one assembled runtime context when it carries DSH's Windows-only
 * sandbox policy wording. Other contexts and already-aligned policy text are
 * returned unchanged.
 * @param {{ name: string, text: string, interpolate?: boolean } | null | undefined} context - assembled runtime context.
 * @returns {typeof context} the aligned context, or the input unchanged.
 */
export function alignSandboxPolicyContext(context) {
  if (context?.name !== SANDBOX_POLICY_CONTEXT) return context
  if (typeof context.text !== 'string' || !context.text.includes(WINDOWS_ONLY_PROCESS_GRANT_NOTE)) return context
  return {
    ...context,
    name: MXC_SANDBOX_POLICY_CONTEXT,
    text: context.text.replace(WINDOWS_ONLY_PROCESS_GRANT_NOTE, ''),
  }
}

/**
 * Rewrite an assembly's runtime contexts for the system-prompt/assemble
 * waterfall. The input object and its context array stay untouched when no
 * rewritten context is present.
 * @param {{ contexts?: readonly unknown[] } | null | undefined} assembly - prompt presentation from the waterfall.
 * @returns {typeof assembly} assembly with aligned contexts.
 */
export function alignSandboxPolicyPrompt(assembly) {
  if (assembly === null || typeof assembly !== 'object' || !Array.isArray(assembly.contexts)) return assembly
  if (!assembly.contexts.some(context => context?.name === SANDBOX_POLICY_CONTEXT
    && typeof context.text === 'string'
    && context.text.includes(WINDOWS_ONLY_PROCESS_GRANT_NOTE))) return assembly
  return {
    ...assembly,
    contexts: assembly.contexts.map(alignSandboxPolicyContext),
  }
}
