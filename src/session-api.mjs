import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { orcaCli, orcaCommand } from './launch.mjs'

const require = createRequire(import.meta.url)
function localClient() {
  const executable = orcaCli()
  const path = resolve(executable, '../../app.asar.unpacked/out/cli/runtime/client.js')
  if (!existsSync(path)) throw new Error('此 Orca 安装无法打开原会话，请更新 Orca。')
  const { RuntimeClient } = require(path)
  return new RuntimeClient(undefined, 10_000, null, null, executable)
}

async function workspaceSessionRows(workspaceId, environment = 'local', run = orcaCommand) {
  const shown = await run(['worktree', 'show', '--worktree', workspaceId], 7000, environment)
  const canonical = shown.ok && shown.result?.worktree?.id
  if (!canonical) throw new Error('无法确认原会话的工作区，请重连目标服务器。')
  const reply = await run(['agent', 'list', '--worktree', workspaceId], 10_000, environment)
  if (!reply.ok || !Array.isArray(reply.result?.agents)) throw new Error('无法读取 Orca 会话列表。')
  return reply.result.agents.filter(row => row.hostId === (shown.result.worktree.hostId ?? 'local') && row.worktreeId === canonical
    && typeof row.orcaSessionId === 'string' && ['chat', 'terminal'].includes(row.kind))
    .map(row => ({ sessionId: row.orcaSessionId.replace(/^orca_session_id:/, ''), surface: row.kind,
      agent: row.agent, title: String(row.title || row.agent || '会话').slice(0, 256), workspaceId: row.worktreeId,
      workspaceName: String(row.workspace || '').slice(0, 256), paneKey: row.paneKey }))
}

export async function listWorkspaceSessions(workspaceId, environment, run = orcaCommand) {
  return (await workspaceSessionRows(workspaceId, environment, run)).map(({ paneKey: _paneKey, ...row }) => row)
}

export async function agentSessionState(sessionId, environment, run = orcaCommand) {
  if (typeof sessionId !== 'string' || !/^(?:orca_session_id:)?[\w-]{1,238}$/.test(sessionId)) return 'unknown'
  const id = sessionId.startsWith('orca_session_id:') ? sessionId : `orca_session_id:${sessionId}`
  try {
    // An agent can have no open panes and still exist in Orca's session history.
    const reply = await run(['agent', 'show', '--id', id], 7000, environment)
    if (reply.ok && typeof reply.result?.orcaSessionId === 'string') return 'present'
    if (!reply.ok && reply.error?.code === 'agent_unknown') return 'deleted'
  } catch { /* The runtime did not confirm deletion. */ }
  return 'unknown'
}

export async function openLinkedSession(link) {
  if (link.surface === 'chat' && ((link.environment && link.environment !== 'local') || (link.hostId && link.hostId !== 'local'))) {
    throw new Error('远程聊天已关联，请在对应服务器的 Orca 会话历史中打开；当前接口无法确认本机已打开原聊天，不会新建或重复发送。')
  }
  const shown = await orcaCommand(['worktree', 'show', '--worktree', link.workspaceId], 7000, link.environment)
  const canonical = shown.ok && shown.result?.worktree?.id
  if (!canonical) throw new Error('无法确认关联工作区，请重连目标服务器；关联仍保留。')
  if (link.surface === 'chat' && link.sessionId) {
    const result = await localClient().call('agentSession.reveal', { sessionId: link.sessionId })
    if (!result.ok || result.result?.ok !== true || result.result?.sessionId !== link.sessionId) {
      throw new Error('原会话无法打开，请检查原工作区或 Orca 会话历史；关联记录仍然保留。')
    }
    return
  }
  // Never start another Agent or resume into a new terminal on this action.
  let handle = link.handle
  if (!handle && link.sessionId) {
    const sessions = await workspaceSessionRows(link.workspaceId, link.environment)
    const row = sessions.find(row => row.sessionId === link.sessionId)
    if (row?.paneKey) {
      const inventory = await orcaCommand(['terminal', 'list'], 7000, link.environment)
      const terminals = inventory.result?.terminals?.filter(terminal =>
        `${terminal.tabId}:${terminal.leafId}` === row.paneKey && terminal.worktreeId === canonical) ?? []
      if (terminals.length === 1) handle = terminals[0].handle
    }
  }
  if (!handle) throw new Error('原终端已关闭，请在 Orca 会话历史中打开；不会新建或重复发送。')
  const inventory = await orcaCommand(['terminal', 'list'], 7000, link.environment)
  const terminal = inventory.result?.terminals?.find(row => row.handle === handle && row.worktreeId === canonical)
  if (!inventory.ok || !terminal) throw new Error('原终端已关闭或不再属于关联工作区，无法打开；关联记录仍然保留。')
  const reply = await orcaCommand(['terminal', 'switch', '--terminal', handle], 10_000, link.environment)
  if (!reply.ok || reply.result?.focus?.navigated === false || reply.result?.navigated === false) throw new Error('未确认本机打开原终端，请在对应服务器检查；关联记录仍然保留。')
}
