import { ErdaError } from './erda'
import { orcaCommand } from './launch.mjs'
import type { OrcaRoute } from './protocol'

/** Ask the desktop runtime to resolve the host's exact identity, then copy its address.
 * hostId is location metadata, never a pairing/environment selector. */
type WorktreeReply = {
  ok: boolean
  error?: { code?: string }
  result?: { worktree?: { id?: string; hostId?: string; address?: { environment?: string; worktree?: string } } }
}

type Environment = { id?: string; runtimeId?: string }
type EnvironmentReply = { ok: boolean; result?: { environments?: Environment[] } }

function routeFrom(reply: WorktreeReply): OrcaRoute & { id: string } | undefined {
  const row = reply.result?.worktree
  if (!reply.ok || !row?.address?.environment || !row.address.worktree) return undefined
  return { id: row.address.worktree, environment: row.address.environment, ...(row.hostId && { hostId: row.hostId }) }
}

export async function workspaceRoute(id: string, run = orcaCommand): Promise<OrcaRoute & { id: string }> {
  const reply = await run(['worktree', 'show', '--worktree', id], 7000, 'local') as WorktreeReply
  const row = reply.result?.worktree
  if (!reply.ok || !row?.address?.environment || !row.address.worktree) {
    // A paired workspace identity is not present in the local catalog. Resolve it
    // against saved servers, but accept only one match to avoid cross-server routing.
    const saved = await run(['environment', 'list'], 7000, 'local') as EnvironmentReply
    const environments = saved.ok && Array.isArray(saved.result?.environments)
      ? saved.result.environments.map(item => item.id).filter((item): item is string => !!item && item !== 'local') : []
    const matches: (OrcaRoute & { id: string })[] = []
    for (const environment of environments) {
      try {
        const remote = routeFrom(await run(['worktree', 'show', '--worktree', id], 7000, environment) as WorktreeReply)
        if (remote) matches.push(remote)
      } catch { /* An unavailable saved server is not a match. */ }
    }
    if (matches.length === 1) return matches[0]
    throw new ErdaError(matches.length > 1
      ? '当前工作区在多个 Orca Server 中匹配，请只保留一个连接后刷新目标。'
      : '无法确认当前工作区的 Orca 服务器地址，请重连服务器并刷新目标；不会回退到本机。')
  }
  if (row.hostId?.startsWith('runtime:')) {
    // A local catalog address reaches that catalog, not the filesystem owner.
    // Resolve the exact saved pairing, then ask THAT server for its own address.
    const saved = await run(['environment', 'list'], 7000, 'local') as EnvironmentReply
    const runtimeId = row.hostId.slice('runtime:'.length)
    const pair = saved.ok && saved.result?.environments?.find(pair => pair.id === runtimeId || pair.runtimeId === runtimeId)
    const raw = (row as { id?: string }).id
    if (pair?.id && raw) {
      const remote = await run(['worktree', 'show', '--worktree', `id:${raw}`], 7000, pair.id) as WorktreeReply
      const target = remote.result?.worktree
      if (remote.ok && target?.address?.environment === pair.id && target.address.worktree) {
        return { id: target.address.worktree, environment: target.address.environment, ...(target.hostId && { hostId: target.hostId }) }
      }
    }
    throw new ErdaError('远程 Orca 未确认工作区地址，请重连服务器并刷新目标；不会回退到本机。')
  }
  return { id: row.address.worktree, environment: row.address.environment, ...(row.hostId && { hostId: row.hostId }) }
}
