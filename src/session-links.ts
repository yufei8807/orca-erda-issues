import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { Project, SessionLink } from './protocol'
import { ErdaError, issueId } from './erda'

export class SessionLinks {
  constructor(private readonly storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>) {}
  private key(project: Project, id: string): string {
    return `issue-sessions:${project.org}:${issueId(project.project)}:${issueId(id)}`
  }
  async list(project: Project, id: string): Promise<SessionLink[]> {
    const value = await this.storage.get(this.key(project, id))
    if (value === null) return []
    if (!Array.isArray(value)) throw new ErdaError('会话关联数据无效，请检查插件存储。')
    const rows: SessionLink[] = []
    for (const row of value) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string'
          || typeof row.agent !== 'string' || typeof row.workspaceId !== 'string' || typeof row.createdAt !== 'string'
          || typeof row.workspaceName !== 'string' || typeof row.title !== 'string'
          || !['sent', 'draft', 'manual'].includes(String(row.mode)) || !['chat', 'terminal'].includes(String(row.surface))
          || (row.sessionId !== undefined && (typeof row.sessionId !== 'string' || !row.sessionId || row.sessionId.length > 256))
          || (row.handle !== undefined && (typeof row.handle !== 'string' || !row.handle || row.handle.length > 512))
          || (row.environment !== undefined && (typeof row.environment !== 'string' || !row.environment || row.environment.length > 256 || /[\u0000-\u001f]/.test(row.environment)))
          || (row.hostId !== undefined && (typeof row.hostId !== 'string' || !row.hostId || row.hostId.length > 256))
          || (!row.sessionId && !row.handle)) throw new ErdaError('会话关联记录不完整。')
      rows.push(row as unknown as SessionLink)
    }
    return rows
  }
  async add(project: Project, id: string, link: Omit<SessionLink, 'id' | 'createdAt'>): Promise<void> {
    const links = await this.list(project, id)
    if (!link.sessionId && !link.handle) return
    const existing = links.find(row => (row.environment ?? 'local') === (link.environment ?? 'local')
      && (row.hostId ?? 'local') === (link.hostId ?? 'local') && row.workspaceId === link.workspaceId
      && row.surface === link.surface && (link.sessionId ? row.sessionId === link.sessionId : row.handle === link.handle))
    if (existing) return
    if (links.length >= 40) throw new ErdaError('此事项的关联会话已达 40 条上限。')
    const record = { ...link, id: crypto.randomUUID(), createdAt: new Date().toISOString() }
    await this.storage.set(this.key(project, id), [...links, record] as unknown as JsonValue)
  }
  async get(project: Project, id: string, linkId: string): Promise<SessionLink> {
    const link = (await this.list(project, id)).find(row => row.id === linkId)
    if (!link) throw new ErdaError('此会话未与当前事项关联，请刷新关联列表。')
    return link
  }
}
