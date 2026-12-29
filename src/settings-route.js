/**
 * Host side of the plugin settings page: a read-only support-status route
 * exposed only when the Web connection service is mounted.
 *
 * The route is optional so the sandbox provider keeps working in headless and
 * ACP compositions, which do not mount the browser-facing services.
 */
import { probeSupportStatusAsync, SUPPORT_STATUS_PATH } from './support-status.js'

/**
 * Build the exact Fetch route that answers the settings page.
 *
 * @param {() => Record<string, unknown> | Promise<Record<string, unknown>>} [readStatus] - status reader override for tests.
 * @returns {{ path: string, methods: string[], requestBody: 'buffered', fetch: () => Promise<Response> }} route registration.
 */
export function createSupportStatusRoute(readStatus = () => probeSupportStatusAsync()) {
  return {
    path: SUPPORT_STATUS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch() {
      const body = await readStatus()
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      })
    },
  }
}

/**
 * Register the support-status route when the Web connection service exists.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {() => Record<string, unknown> | Promise<Record<string, unknown>>} [readStatus] - status reader override for tests.
 * @returns {void}
 */
export function registerSupportStatusRoute(ctx, readStatus) {
  ctx.inject(['connection'], (scope) => {
    scope.effect(
      () => scope.connection.fetch.register(createSupportStatusRoute(readStatus)),
      'sandbox-mxc: support status route',
    )
  })
}
