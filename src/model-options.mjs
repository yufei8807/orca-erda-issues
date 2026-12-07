import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)

export class ModelCatalogError extends Error {}

export function sanitizeModelOptions(catalog, saved = {}, accepts = () => true) {
  const models = []
  const seen = new Set()
  for (const row of catalog.models ?? []) {
    if (typeof row.id !== 'string' || !row.id || row.id.length > 256 || /[\u0000-\u001f]/.test(row.id) || seen.has(row.id)) continue
    if (!accepts(row.id, '')) continue
    seen.add(row.id)
    // Do not pass account descriptions, tokens, quota, or provider configuration into the panel.
    const efforts = (row.effortsKnown === false ? [] : row.efforts ?? []).filter(choice =>
      typeof choice.value === 'string' && accepts(row.id, choice.value)).map(choice => ({ id: choice.value, name: choice.label || choice.value }))
    models.push({ id: row.id, name: typeof row.label === 'string' ? row.label : row.id, efforts,
      ...(row.defaultEffort && efforts.some(e => e.id === row.defaultEffort) ? { defaultEffort: row.defaultEffort } : {}) })
  }
  const savedModel = models.find(model => model.id === saved.model)
  return { models, ...(savedModel ? { model: savedModel.id,
    ...(savedModel.efforts.some(e => e.id === saved.effort) ? { effort: saved.effort } : {}) } : {}) }
}

export async function agentModelOptions(executable, { agent, workspaceId, environment = 'local' }, signal) {
  if (signal?.aborted) throw new Error('模型读取已取消。')
  if (environment === 'local') return readAgentModelOptions(executable, agent, workspaceId, environment, signal)
  // Orca's paired transport holds its feature flags in a process-wide array.
  const entry = fileURLToPath(new URL('./remote-model-catalog.mjs', import.meta.url))
  let reply
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [entry, executable, agent, workspaceId, environment], {
      signal, timeout: 90_000, maxBuffer: 1024 * 1024, windowsHide: true,
      ...(process.versions.electron && { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }),
    })
    reply = JSON.parse(stdout)
  } catch {
    throw new Error(signal?.aborted ? '模型读取已取消。' : '无法读取远程模型目录，请刷新模型或沿用远程 Orca 配置。')
  }
  if (!reply.ok) throw new Error(reply.error)
  return reply.value
}

export async function readAgentModelOptions(executable, agent, workspaceId, environment, signal, enableCatalog) {
  const root = resolve(executable, '../../app.asar.unpacked/out')
  if (!existsSync(`${root}/cli/runtime/client.js`)) throw new ModelCatalogError('此 Orca 安装无法读取模型目录，请更新 Orca。')
  // Mirror the CLI bootstrap before the embedded client reads saved pairings.
  const storePath = `${root}/shared/remote-runtime/host-store/runtime-environment-store-execution.js`
  if (environment !== 'local' && existsSync(storePath)) {
    const store = require(storePath)
    if (!store.environmentStoreRunsInline()) store.useInlineEnvironmentStoreForCli()
  }
  const { RuntimeClient } = require(`${root}/cli/runtime/client.js`)
  const { checkAgentLaunchModelPreferences } = require(`${root}/shared/agent-launch/choices/agent-launch-model-preferences.js`)
  const client = new RuntimeClient(undefined, 25_000, null, environment === 'local' ? null : environment, executable)
  const status = await client.call('status.get')
  if (!status.ok) throw new ModelCatalogError('无法确认 Orca 运行时状态，请刷新模型。')
  if (!status.result?.capabilities?.includes('agent-session.coherent-model-catalog.v1')) {
    if (environment !== 'local') return { models: [] }
    throw new ModelCatalogError('此 Orca 版本不支持可靠的模型目录，请更新 Orca。')
  }
  if (signal?.aborted) throw new Error('模型读取已取消。')
  const settings = await client.call('settings.getAgentLaunch')
  if (environment !== 'local' && !enableCatalog?.(root)) return { models: [] }
  const catalog = await readModelCatalog(client, { agent, worktree: workspaceId }, environment, signal)
  if (catalog === null) return { models: [] }
  if (!catalog || catalog.origin === 'unknown' || !Array.isArray(catalog.models) || !catalog.models.length) {
    throw new ModelCatalogError('未读到当前账号的模型列表，请重试或检查 Orca 的 Agent 登录配置。')
  }
  const saved = settings.result?.settings?.agentChoices?.defaults?.[agent]?.options ?? {}
  const result = sanitizeModelOptions(catalog, saved, (model, effort) => !checkAgentLaunchModelPreferences({
    agent, model, ...(effort && { effort }), createsWorktree: false,
  }).refusal)
  if (!result.models.length) throw new ModelCatalogError('此 Agent 没有可在启动时指定的模型。')
  return result
}

function catalogUnsupported(error) {
  return error?.code === 'structured_agent_session_unsupported'
    || (error?.code === 'runtime_error' && error.message === 'structured_agent_session_unsupported')
}

export async function readModelCatalog(client, request, environment, signal) {
  let reply
  try {
    reply = await client.call('agentSession.modelCatalog', request)
    if (reply.ok && (reply.result?.listingInProgress || reply.result?.waitExpired) && !signal?.aborted) {
      reply = await client.call('agentSession.modelCatalog', { ...request, waitForListing: true })
    }
  } catch (error) {
    if (signal?.aborted) throw new Error('模型读取已取消。')
    if (environment !== 'local' && catalogUnsupported(error)) return null
    throw error
  }
  if (signal?.aborted) throw new Error('模型读取已取消。')
  // Some Orca versions cannot serve a catalog to a paired caller.
  if (environment !== 'local' && !reply.ok && catalogUnsupported(reply.error)) return null
  return reply.ok ? reply.result : undefined
}

export function modelLaunchArgs({ model, effort }) {
  if (effort && !model) throw new Error('选择思考级别前，请先选择模型。')
  return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])]
}
