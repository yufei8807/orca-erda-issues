import { execFile } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { fillAgentDraft } from './agent-draft.mjs'
import { agentModelOptions, modelLaunchArgs } from './model-options.mjs'

export function orcaCli() {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  const marker = '/Orca.app/Contents/'
  const prefix = process.execPath.indexOf(marker)
  if (prefix !== -1) return process.execPath.slice(0, prefix) + marker + 'Resources/bin/orca'
  if (process.platform === 'darwin') return '/Applications/Orca.app/Contents/Resources/bin/orca'
  return process.platform === 'linux' ? 'orca-ide' : 'orca'
}

export function imageSource(mime, bytes) {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}

export function environmentSelector(environment = 'local') {
  if (typeof environment !== 'string' || !environment || environment.length > 256 || /[\u0000-\u001f]/.test(environment)) {
    throw new Error('Orca 目标服务器无效，请刷新目标。')
  }
  return environment
}

export function orcaCommand(args, timeout, environment = 'local') {
  const target = environmentSelector(environment)
  return new Promise((resolve, reject) => {
    // `environment list` addresses the local pairing store and rejects an
    // explicit `--environment local`; all workspace commands remain scoped.
    const scope = args[0] === 'environment' && args[1] === 'list' ? [] : ['--environment', target]
    execFile(orcaCli(), [...args, ...scope, '--json'], { timeout, maxBuffer: 1024 * 1024 }, (_error, stdout) => {
      // Do not forward subprocess errors: they may include the issue text from argv.
      try { resolve(JSON.parse(stdout)) } catch { reject(new Error('Orca 未返回启动回执。')) }
    })
  })
}

const command = (args, timeout, environment) => orcaCommand(['agent', ...args], timeout, environment)

export async function installedAgents(environment = 'local') {
  const reply = await command(['installed'], 10_000, environment)
  if (!reply.ok || !Array.isArray(reply.result?.agents)) return []
  return reply.result.agents
}

export function launchReceipt(reply) {
  if (!reply.ok) {
    const id = reply.error?.data?.operationId
    throw new Error(id && /^[\w-]{1,100}$/.test(id)
      ? `Orca 未确认启动（操作 ${id}）。请检查现有会话，勿直接重复发送。`
      : 'Orca 没有确认启动。请检查当前工作区和所选 Agent 是否已安装。')
  }
  const { outcome, prompt } = reply.result ?? {}
  if (typeof outcome?.handle !== 'string') throw new Error('Orca 未返回会话编号，请检查当前工作区。')
  return { handle: outcome.handle, surface: outcome.kind === 'structured' ? 'chat' : 'terminal',
    delivered: prompt?.outcome === 'journaled' || prompt?.outcome === 'handed-to-terminal',
    ...(typeof outcome.sessionId === 'string' && { sessionId: outcome.sessionId }) }
}

export const readAgentModels = (input, signal) => agentModelOptions(orcaCli(), input, signal)

export function agentLaunchArgs(input) {
  return ['launch', '--agent', input.agent, '--worktree', input.workspaceId, '--focus', ...modelLaunchArgs(input), `--prompt=${input.prompt}`]
}

export async function launchAgent(input) {
  return launchReceipt(await command(agentLaunchArgs(input), 55_000, input.environment))
}

export function draftLaunchArgs(input) {
  return ['launch', '--agent', input.agent, '--worktree', input.workspaceId, '--surface', 'chat', '--focus', ...modelLaunchArgs(input)]
}

export async function openAgentDraft(input, signal, launch = command, fill = fillAgentDraft) {
  if (signal?.aborted) throw new Error('打开草稿已取消。')
  let reply
  try { reply = await launch(draftLaunchArgs(input), 55_000, input.environment) }
  catch { return { kind: 'manual', opened: false, prompt: input.prompt } }
  const outcome = reply?.result?.outcome
  const opened = reply?.ok === true && outcome?.kind === 'structured'
  const identity = reply?.ok && typeof outcome?.handle === 'string' ? {
    handle: outcome.handle, surface: opened ? 'chat' : 'terminal',
    ...(typeof outcome.sessionId === 'string' && { sessionId: outcome.sessionId }),
  } : {}
  // Accessibility filling is verified only for this runtime's local composer. Never
  // write into an unrelated local draft after opening a remote chat.
  if (opened && (!input.environment || input.environment === 'local') && (!input.hostId || input.hostId === 'local') && !signal?.aborted && await fill(orcaCli(), { worktreeId: reply.result.worktreeId, sessionId: outcome.sessionId }, input.prompt, signal)) {
    return { kind: 'filled', ...identity }
  }
  return { kind: 'manual', opened, prompt: input.prompt, ...identity }
}
