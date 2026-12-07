import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { ModelCatalogError, readAgentModelOptions } from './model-options.mjs'

const require = createRequire(import.meta.url)

function enableCatalog(root) {
  const transportPath = `${root}/cli/runtime/connection/websocket-transport.js`
  const capabilitiesPath = `${root}/shared/agent-session/capabilities`
  const sessionPath = `${capabilitiesPath}/agent-session-runtime-capabilities.js`
  const surfacePath = `${capabilitiesPath}/structured-agent-session-surface-capabilities.js`
  if (![transportPath, sessionPath, surfacePath].every(existsSync)) return false
  const { CLI_CLIENT_CAPABILITIES: flags } = require(transportPath)
  const session = require(sessionPath)
  const surface = require(surfacePath)
  const required = [session.STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    session.CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY, surface.AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY]
  if (!Array.isArray(flags) || Object.isFrozen(flags) || !required.every(flag => typeof flag === 'string')) return false
  for (const flag of [...required, surface.AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY, surface.AGENT_SESSION_MODEL_CATALOG_PROGRESS_CAPABILITY]) {
    if (typeof flag === 'string' && !flags.includes(flag)) flags.push(flag)
  }
  return true
}

const [executable, agent, workspaceId, environment] = process.argv.slice(2)
let reply
try {
  reply = { ok: true, value: await readAgentModelOptions(executable, agent, workspaceId, environment, undefined, enableCatalog) }
} catch (error) {
  reply = { ok: false, error: error instanceof ModelCatalogError ? error.message
    : '无法读取远程模型目录，请刷新模型或沿用远程 Orca 配置。' }
}
process.stdout.write(JSON.stringify(reply))
