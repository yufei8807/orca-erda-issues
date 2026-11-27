import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { orcaCli, orcaCommand } from './launch.mjs'

const require = createRequire(import.meta.url)
function client() {
  const executable = orcaCli()
  const path = resolve(executable, '../../app.asar.unpacked/out/cli/runtime/client.js')
  if (!existsSync(path)) throw new Error('此 Orca 安装无法打开原会话，请更新 Orca。')
  const { RuntimeClient } = require(path)
  return new RuntimeClient(undefined, 10_000, null, null, executable)
}

async function workspaceSessionRows(workspaceId) {
  const reply = await client().call('agent.list', { worktreeId: workspaceId })
  if (!reply.ok || !Array.isArray(reply.result?.agents)) throw new Error('无法读取 Orca 会话列表。')
  return reply.result.agents.filter(row => row.hostId === 'local' && row.worktreeId === workspaceId
    && typeof row.orcaSessionId === 'string' && ['chat', 'terminal'].includes(row.kind))
    .map(row => ({ sessionId: row.orcaSessionId.replace(/^orca_session_id:/, ''), surface: row.kind,
      agent: row.agent, title: String(row.title || row.agent || '会话').slice(0, 256), workspaceId: row.worktreeId,
      workspaceName: String(row.workspace || '').slice(0, 256), paneKey: row.paneKey }))
}

export async function listWorkspaceSessions(workspaceId) {
  return (await workspaceSessionRows(workspaceId)).map(({ paneKey: _paneKey, ...row }) => row)
}

export async function openLinkedSession(link) {
  if (link.surface === 'chat' && link.sessionId) {
    const result = await client().call('agentSession.reveal', { sessionId: link.sessionId })
    if (!result.ok || result.result?.ok !== true || result.result?.sessionId !== link.sessionId) {
      throw new Error('原会话无法打开，请检查原工作区或 Orca 会话历史；关联记录仍然保留。')
    }
    return
  }
  // Never start another Agent or resume into a new terminal on this action.
  let handle = link.handle
  if (!handle && link.sessionId) {
    const sessions = await workspaceSessionRows(link.workspaceId)
    const row = sessions.find(row => row.sessionId === link.sessionId)
    if (row?.paneKey) {
      const inventory = await orcaCommand(['terminal', 'list'], 7000)
      const terminals = inventory.result?.terminals?.filter(terminal =>
        `${terminal.tabId}:${terminal.leafId}` === row.paneKey && terminal.worktreeId === link.workspaceId) ?? []
      if (terminals.length === 1) handle = terminals[0].handle
    }
  }
  if (!handle) throw new Error('原终端已关闭，请在 Orca 会话历史中打开；不会新建或重复发送。')
  const inventory = await orcaCommand(['terminal', 'list'], 7000)
  const terminal = inventory.result?.terminals?.find(row => row.handle === handle && row.worktreeId === link.workspaceId)
  if (!inventory.ok || !terminal) throw new Error('原终端已关闭或不再属于关联工作区，无法打开；关联记录仍然保留。')
  const reply = await orcaCommand(['terminal', 'switch', '--terminal', handle], 10_000)
  if (!reply.ok) throw new Error('原终端或工作区已关闭，无法打开；关联记录仍然保留。')
}
