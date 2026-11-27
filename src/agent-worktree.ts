import { ErdaError } from './erda'
import { relative, isAbsolute, sep, dirname, basename } from 'node:path'
import type { WorktreeRepo } from './protocol'
import { orcaCommand } from './launch.mjs'

type Reply<T> = { ok: boolean; result?: T; error?: { code?: string } }

export type LocalWorktreeRepo = WorktreeRepo & { path: string }

export async function availableWorktreeRepos(workspaceId: string): Promise<LocalWorktreeRepo[]> {
  const [context, registered] = await Promise.all([
    orcaCommand(['worktree', 'show', '--worktree', workspaceId], 7000) as Promise<Reply<{ worktree: Workspace }>>,
    orcaCommand(['repo', 'list'], 7000) as Promise<Reply<{ repos: RegisteredRepo[] }>>,
  ])
  if (!context.ok || !context.result?.worktree || !registered.ok || !Array.isArray(registered.result?.repos)) {
    throw new ErdaError('无法读取 Orca 的 Git 仓库，请刷新目标后重试。')
  }
  return worktreeRepos(context.result.worktree, registered.result.repos)
}

export async function agentWorktreeState(id: string, run = orcaCommand): Promise<'present' | 'deleted' | 'unknown'> {
  if (typeof id !== 'string' || !id || id.length > 4096) throw new ErdaError('工作区编号无效。')
  try {
    // Launch receipts use raw workspace ids; the plugin host list often uses identity:<key>.
    // Let Orca resolve the selector instead of comparing two different address formats.
    const shown = await run(['worktree', 'show', '--worktree', id], 7000) as Reply<{ worktree?: { id?: string } }>
    if (shown.ok && shown.result?.worktree?.id) return 'present'
    if (shown.error?.code !== 'selector_not_found') return 'unknown'
    // Folder workspaces are not in worktree list; their exact lookup is authoritative.
    if (/^(?:id:)?folder:/.test(id)) return 'deleted'
    const reply = await run(['worktree', 'list', '--limit', '10000'], 7000) as Reply<{
      worktrees: { id: string; hostId?: string; identity?: { key?: string } }[]; truncated: boolean; totalCount: number;
      hostScope?: { hostIds: string[]; omittedHostIds: string[] };
    }>
    if (!reply.ok || !Array.isArray(reply.result?.worktrees)) return 'unknown'
    if (reply.result.worktrees.some(row => row.id === id || `id:${row.id}` === id
      || (row.identity?.key && `identity:${row.identity.key}` === id))) return 'present'
    if (reply.result.truncated !== false || reply.result.totalCount !== reply.result.worktrees.length
      || !reply.result.hostScope?.hostIds.includes('local') || reply.result.hostScope.omittedHostIds.length
      || reply.result.worktrees.some(row => row.hostId !== 'local')) return 'unknown'
    if (!id.includes('::') && !id.startsWith('identity:wt2:local:')) return 'unknown'
    return 'deleted'
  } catch { return 'unknown' }
}

export async function createAgentWorktree(repo: WorktreeRepo, issueId: string, run = orcaCommand): Promise<{ id: string; name: string }> {
  if (!/^[1-9]\d{0,15}$/.test(issueId)) throw new ErdaError('事项编号无效。')
  const name = `erda-${issueId}`
  const args = ['worktree', 'create', '--name', name, '--repo', `id:${repo.id}`, '--no-parent', '--setup', 'skip']
  if (repo.base) args.push('--base-branch', repo.base)
  if (repo.branchPrefix) args.push('--branch', `${repo.branchPrefix}${name}`)
  let reply: Reply<{ worktree?: { id?: string; displayName?: string; branch?: string } }>
  try { reply = await run(args, 45_000) as typeof reply }
  catch { throw new ErdaError(`未确认工作区 ${name} 是否已创建，请先检查 Orca，避免重复创建。`) }
  const result = reply.result?.worktree
  if (!reply.ok || !result?.id) {
    throw new ErdaError(`未确认工作区 ${name} 创建成功，请检查 Orca、仓库和基准分支后再试。`)
  }
  return { id: result.id, name: result.displayName || result.branch || name }
}

type RegisteredRepo = { id: string; kind: string; displayName?: string; path: string }
type Workspace = { repoId: string; path: string; hostId?: string; address?: { environment?: string } }

export function worktreeRepos(workspace: Workspace, repos: RegisteredRepo[]): LocalWorktreeRepo[] {
  if (!workspace?.path || workspace.address?.environment !== 'local' || (workspace.hostId && workspace.hostId !== 'local')) return []
  const folder = workspace.repoId?.startsWith('folder-workspace:')
  return repos.flatMap(repo => {
    if (repo.kind !== 'git' || !repo.id || !repo.path) return []
    const child = folder ? relative(workspace.path, repo.path) : ''
    const inside = !!child && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
    if (folder ? !inside : repo.id !== workspace.repoId) return []
    const name = repo.displayName || basename(repo.path)
    const hfhfz = basename(dirname(repo.path)) === 'hfhfz' && ['srm', 'iam', 'terminus-workflow', 'terminus-notice', 'srm-deploy-manifests'].includes(basename(repo.path))
    return [{ id: repo.id, name: child || name, path: repo.path, ...(hfhfz && { base: 'feature/develop', branchPrefix: 'feature/yufei/' }) }]
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export function requireWorktreeRepo<T extends WorktreeRepo>(repos: T[], repoId: string): T {
  const repo = repos.find(row => row.id === repoId)
  if (!repo) throw new ErdaError('所选 Git 仓库不在当前工作区内，请刷新目标后重新选择。')
  return repo
}
