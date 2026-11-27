import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)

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

export async function agentModelOptions(executable, { agent, workspaceId }, signal) {
  const root = resolve(executable, '../../app.asar.unpacked/out')
  if (!existsSync(`${root}/cli/runtime/client.js`)) throw new Error('此 Orca 安装无法读取模型目录，请更新 Orca。')
  const { RuntimeClient } = require(`${root}/cli/runtime/client.js`)
  const { checkAgentLaunchModelPreferences } = require(`${root}/shared/agent-launch/choices/agent-launch-model-preferences.js`)
  const client = new RuntimeClient(undefined, 25_000, null, null, executable)
  const status = await client.call('status.get')
  if (!status.result?.capabilities?.includes('agent-session.coherent-model-catalog.v1')) throw new Error('此 Orca 版本不支持可靠的模型目录，请更新 Orca。')
  if (signal?.aborted) throw new Error('模型读取已取消。')
  const settings = await client.call('settings.getAgentLaunch')
  const request = { agent, worktree: workspaceId }
  let reply = await client.call('agentSession.modelCatalog', request)
  if (reply.result?.listingInProgress) reply = await client.call('agentSession.modelCatalog', { ...request, waitForListing: true })
  if (signal?.aborted) throw new Error('模型读取已取消。')
  const catalog = reply.result
  if (!reply.ok || !catalog || catalog.origin === 'unknown' || !Array.isArray(catalog.models) || !catalog.models.length) {
    throw new Error('未读到当前账号的模型列表，请重试或检查 Orca 的 Agent 登录配置。')
  }
  const saved = settings.result?.settings?.agentChoices?.defaults?.[agent]?.options ?? {}
  const result = sanitizeModelOptions(catalog, saved, (model, effort) => !checkAgentLaunchModelPreferences({
    agent, model, ...(effort && { effort }), createsWorktree: false,
  }).refusal)
  if (!result.models.length) throw new Error('此 Agent 没有可在启动时指定的模型。')
  return result
}

export function modelLaunchArgs({ model, effort }) {
  if (effort && !model) throw new Error('选择思考级别前，请先选择模型。')
  return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])]
}
