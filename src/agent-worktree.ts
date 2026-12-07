import { ErdaError } from './erda'
import { relative, isAbsolute, sep, dirname, basename } from 'node:path'
import type { WorktreeRepo } from './protocol'
import { orcaCommand } from './launch.mjs'

type Reply<T> = { ok: boolean; result?: T; error?: { code?: string } }

export type LocalWorktreeRepo = WorktreeRepo & { path: string }

export async function availableWorktreeRepos(workspaceId: string, environment = 'local', run = orcaCommand): Promise<LocalWorktreeRepo[]> {
  const context = await run(['worktree', 'show', '--worktree', workspaceId], 7000, environment) as Reply<{ worktree: Workspace }>
  const workspace = context.result?.worktree
  if (!context.ok || !workspace) throw new ErdaError('无法读取目标 Orca 的工作区，请确认服务器连接并刷新目标；不会改用本机仓库。')
  if (workspace.address?.environment !== environment) throw new ErdaError('工作区的服务器地址无法确认，请重新连接并刷新目标。')
  if (workspace.hostId && workspace.hostId !== 'local') {
    const reply = await run(['project', 'setups', '--host', workspace.hostId], 10_000, environment) as Reply<{ setups: {
      id: string; projectId: string; repoId: string; path: string; kind: string; displayName?: string; hostId: string; setupState: string;
    }[] }>
    if (!reply.ok || !Array.isArray(reply.result?.setups)) throw new ErdaError('无法读取远程主机的项目仓库，请重连服务器后刷新目标；不会回退到本机。')
    const repos = reply.result.setups.filter(row => row.setupState === 'ready'
      && (row.hostId === workspace.hostId || workspace.hostId!.startsWith('runtime:') && row.hostId === 'local'))
      .map(row => ({ id: row.repoId, kind: row.kind, path: row.path, displayName: row.displayName, projectSetupId: row.id, projectId: row.projectId }))
    return worktreeRepos(workspace, repos)
  }
  const registered = await run(['repo', 'list'], 7000, environment) as Reply<{ repos: RegisteredRepo[] }>
  if (!registered.ok || !Array.isArray(registered.result?.repos)) {
    throw new ErdaError('无法读取目标服务器的 Git 仓库，请确认服务器连接并刷新目标；不会回退到本机。')
  }
  return worktreeRepos(workspace, registered.result.repos)
}

export async function agentWorktreeState(id: string, run = orcaCommand, environment = 'local', hostId = 'local'): Promise<'present' | 'deleted' | 'unknown'> {
  if (typeof id !== 'string' || !id || id.length > 4096) throw new ErdaError('工作区编号无效。')
  try {
    // Launch receipts use raw workspace ids; the plugin host list often uses identity:<key>.
    // Let Orca resolve the selector instead of comparing two different address formats.
    const shown = await run(['worktree', 'show', '--worktree', id], 7000, environment) as Reply<{ worktree?: { id?: string } }>
    if (shown.ok && shown.result?.worktree?.id) return 'present'
    if (shown.error?.code !== 'selector_not_found') return 'unknown'
    // Folder workspaces are not in worktree list; their exact lookup is authoritative.
    if (/^(?:id:)?folder:/.test(id)) return hostId === 'local' ? 'deleted' : 'unknown'
    const reply = await run(['worktree', 'list', '--limit', '10000'], 7000, environment) as Reply<{
      worktrees: { id: string; hostId?: string; identity?: { key?: string } }[]; truncated: boolean; totalCount: number;
      hostScope?: { hostIds: string[]; omittedHostIds: string[] };
    }>
    if (!reply.ok || !Array.isArray(reply.result?.worktrees)) return 'unknown'
    if (reply.result.worktrees.some(row => row.id === id || `id:${row.id}` === id
      || (row.identity?.key && `identity:${row.identity.key}` === id))) return 'present'
    if (reply.result.truncated !== false || reply.result.totalCount !== reply.result.worktrees.length
      || !reply.result.hostScope?.hostIds.includes(hostId) || reply.result.hostScope.omittedHostIds.length
      || reply.result.worktrees.some(row => row.hostId !== hostId)) return 'unknown'
    if (!id.includes('::') && !id.startsWith(`identity:wt2:${hostId}:`)) return 'unknown'
    return 'deleted'
  } catch { return 'unknown' }
}

export async function createAgentWorktree(repo: WorktreeRepo, issueId: string, run = orcaCommand): Promise<{ id: string; name: string; environment?: string; hostId?: string }> {
  if (!/^[1-9]\d{0,15}$/.test(issueId)) throw new ErdaError('事项编号无效。')
  if (repo.hostId && repo.hostId !== 'local' && !repo.projectSetupId) throw new ErdaError('远程仓库缺少已确认的项目主机配置，未创建 Worktree。')
  const name = `erda-${issueId}`
  const args = ['worktree', 'create', '--name', name,
    ...(repo.hostId?.startsWith('runtime:') && repo.projectId ? ['--project', repo.projectId, '--host', repo.hostId]
      : repo.projectSetupId ? ['--project-host-setup', repo.projectSetupId] : ['--repo', `id:${repo.id}`]), '--no-parent', '--setup', 'skip']
  if (repo.base) args.push('--base-branch', repo.base)
  if (repo.branchPrefix) args.push('--branch', `${repo.branchPrefix}${name}`)
  let reply: Reply<{ worktree?: { id?: string; displayName?: string; branch?: string; address?: { worktree?: string; environment?: string }; hostId?: string } }>
  try { reply = await run(args, 45_000, repo.environment ?? 'local') as typeof reply }
  catch { throw new ErdaError(`未确认工作区 ${name} 是否已创建，请先检查 Orca，避免重复创建。`) }
  const result = reply.result?.worktree
  if (!reply.ok || !result?.id) {
    throw new ErdaError(`未确认工作区 ${name} 创建成功，请检查 Orca、仓库和基准分支后再试。`)
  }
  if (repo.environment && repo.environment !== 'local' || repo.hostId && repo.hostId !== 'local') {
    // Create receipts contain raw IDs, not CLI address annotations. Verify exactly
    // once on the selected runtime; a lost lookup must never repeat creation.
    let shown: Reply<{ worktree?: { id?: string; hostId?: string; address?: { environment?: string; worktree?: string } } }>
    try { shown = await run(['worktree', 'show', '--worktree', `id:${result.id}`], 7000, repo.environment ?? 'local') as typeof shown }
    catch { throw new ErdaError(`工作区 ${name} 已创建，但未确认远程地址。请在 Orca 检查，勿重复创建。`) }
    const address = shown.result?.worktree?.address
    if (!shown.ok || address?.environment !== (repo.environment ?? 'local') || !address.worktree
      || (repo.hostId && shown.result?.worktree?.hostId !== repo.hostId)) {
      throw new ErdaError(`工作区 ${name} 已创建，但地址或主机未确认。请在 Orca 检查，勿重复创建。`)
    }
    return { id: address.worktree, name: result.displayName || result.branch || name,
      environment: address.environment, ...(shown.result?.worktree?.hostId && { hostId: shown.result.worktree.hostId }) }
  }
  return { id: result.id, name: result.displayName || result.branch || name }
}

type RegisteredRepo = { id: string; kind: string; displayName?: string; path: string; hostId?: string; executionHostId?: string; connectionId?: string; projectSetupId?: string; projectId?: string }
type Workspace = { repoId: string; path: string; hostId?: string; address?: { environment?: string; worktree?: string } }

export function worktreeRepos(workspace: Workspace, repos: RegisteredRepo[]): LocalWorktreeRepo[] {
  if (!workspace?.path || !workspace.address?.environment) return []
  const environment = workspace.address.environment
  const folder = workspace.repoId?.startsWith('folder-workspace:')
  return repos.flatMap(repo => {
    if (repo.kind !== 'git' || !repo.id || !repo.path || (workspace.hostId && workspace.hostId !== 'local' && !repo.projectSetupId)) return []
    if (!repo.projectSetupId) {
      const owner = repo.executionHostId ?? repo.hostId ?? (repo.connectionId ? `ssh:${repo.connectionId}` : 'local')
      if (owner !== (workspace.hostId ?? 'local')) return []
    }
    const child = folder ? relative(workspace.path, repo.path) : ''
    const inside = !!child && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
    if (folder ? !inside : repo.id !== workspace.repoId) return []
    const name = repo.displayName || basename(repo.path)
    const hfhfz = basename(dirname(repo.path)) === 'hfhfz' && ['srm', 'iam', 'terminus-workflow', 'terminus-notice', 'srm-deploy-manifests'].includes(basename(repo.path))
    return [{ id: repo.id, name: child || name, path: repo.path,
      ...(environment !== 'local' && { environment }), ...(repo.projectSetupId && { projectSetupId: repo.projectSetupId }), ...(repo.projectId && { projectId: repo.projectId }),
      ...(workspace.hostId && workspace.hostId !== 'local' && { hostId: workspace.hostId }), ...(hfhfz && { base: 'feature/develop', branchPrefix: 'feature/yufei/' }) }]
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export function requireWorktreeRepo<T extends WorktreeRepo>(repos: T[], repoId: string): T {
  const repo = repos.find(row => row.id === repoId)
  if (!repo) throw new ErdaError('所选 Git 仓库不在当前工作区内，请刷新目标后重新选择。')
  return repo
}
