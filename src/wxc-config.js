/**
 * Convert the public workload request into the exact one-shot config
 * consumed by the bundled `wxc-exec.exe`.
 *
 * The bundled executable is from `@microsoft/mxc-sdk@1.3.0`. Its stable
 * in-process adapter emits contract version `1.0.0` with this field layout;
 * the CLI reads the same contract through `--config-env`. Keep this module in
 * step with the bundled executable when the SDK is upgraded.
 */
import { randomBytes } from 'node:crypto'

/** Exact one-shot contract version accepted by the bundled wxc-exec. */
export const WXC_CONTRACT_VERSION = '1.0.0'

function plainObject(value, name) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`)
  }
  return value
}

function stringArray(value, name) {
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) {
    throw new TypeError(`${name} must be an array of strings`)
  }
  return [...value]
}

function environmentEntries(environment) {
  plainObject(environment, 'environment')
  const entries = []
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) continue
    if (typeof value !== 'string') {
      throw new TypeError(`environment variable ${JSON.stringify(key)} must be a string`)
    }
    entries.push(`${key}=${value}`)
  }
  return entries
}

function networkPolicy(network) {
  plainObject(network, 'network')
  const output = {}
  if (network.egress !== undefined) output.egress = { ...plainObject(network.egress, 'network.egress') }
  if (network.ingress !== undefined) output.ingress = { ...plainObject(network.ingress, 'network.ingress') }
  return output
}

function uiPolicy(ui) {
  plainObject(ui, 'ui')
  if (ui.allowInputInjection !== undefined && typeof ui.allowInputInjection !== 'boolean') {
    throw new TypeError('ui.allowInputInjection must be a boolean')
  }
  return {
    disable: ui.disable,
    clipboard: ui.clipboard ?? 'none',
    injection: ui.allowInputInjection ?? false,
  }
}

/**
 * Build the `wxc-exec --config-env` payload for one workload invocation.
 *
 * @param {Record<string, unknown>} request - result of buildWorkloadRequest().
 * @returns {Record<string, unknown>} one-shot config accepted by wxc-exec.
 * @throws {TypeError} when the request does not match the supported subset.
 */
export function buildWxcConfig(request) {
  plainObject(request, 'request')
  const containment = plainObject(request.containment, 'containment')
  if (containment.type !== 'processcontainer' || containment.config !== undefined) {
    throw new TypeError('only the fixed BaseContainer ProcessContainer request is supported')
  }
  if (typeof request.command !== 'string' || request.command.length === 0) {
    throw new TypeError('request.command must be a non-empty string')
  }
  if (typeof request.workingDirectory !== 'string' || request.workingDirectory.length === 0) {
    throw new TypeError('request.workingDirectory must be a non-empty string')
  }
  if (request.inheritDefaultEnvironment !== undefined && request.inheritDefaultEnvironment !== false) {
    throw new TypeError('the runner does not support inheritDefaultEnvironment')
  }
  if (request.timeoutMs !== undefined && (!Number.isInteger(request.timeoutMs) || request.timeoutMs < 0)) {
    throw new TypeError('request.timeoutMs must be a non-negative integer')
  }
  const filesystem = plainObject(request.filesystem, 'filesystem')
  const network = networkPolicy(request.network)
  // wxc-exec and the SDK both default an omitted inheritDefaultEnv to false;
  // omit it when false to keep the wire shape identical to the SDK adapter.
  const processConfig = {
    commandLine: request.command,
    timeout: request.timeoutMs ?? 0,
    cwd: request.workingDirectory,
    env: environmentEntries(request.environment),
  }
  return {
    version: WXC_CONTRACT_VERSION,
    containerId: randomBytes(16).toString('hex'),
    containment: 'processcontainer',
    lifecycle: { destroyOnExit: true, preservePolicy: false },
    process: processConfig,
    filesystem: {
      readwritePaths: stringArray(filesystem.readwritePaths ?? [], 'filesystem.readwritePaths'),
      readonlyPaths: stringArray(filesystem.readonlyPaths ?? [], 'filesystem.readonlyPaths'),
      deniedPaths: stringArray(filesystem.deniedPaths ?? [], 'filesystem.deniedPaths'),
    },
    network,
    ui: uiPolicy(request.ui),
    processContainer: { leastPrivilege: false, capabilities: [] },
  }
}