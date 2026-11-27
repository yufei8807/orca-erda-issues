import { ErdaError } from './erda'
import { attachmentChunkSize, attachmentLimit } from './attachment.mjs'

type Transfer = { id: string; panelId: string; name: string; bytes: Uint8Array; offset: number; updatedAt: number }

export class AttachmentStaging {
  private entries = new Map<string, Transfer>()
  private static readonly idleLimit = 120_000

  clear(): void { this.entries.clear() }

  private prune(): void {
    for (const [id, entry] of this.entries) {
      if (Date.now() - entry.updatedAt >= AttachmentStaging.idleLimit) this.entries.delete(id)
    }
  }

  begin(panelId: string, name: string, size: number): { id: string } {
    this.prune()
    if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\u0000-\u001f\u007f/\\]/.test(name)) {
      throw new ErdaError('附件名称无效。')
    }
    if (!Number.isSafeInteger(size) || size < 1 || size > attachmentLimit) throw new ErdaError('文件不能为空，大小须小于 20 MiB。')
    const previous = [...this.entries.values()].find(entry => entry.panelId === panelId)
    if (previous) this.entries.delete(previous.id)
    if (this.entries.size >= 2) throw new ErdaError('还有附件正在处理，请稍后再试。')
    const id = crypto.randomUUID()
    this.entries.set(id, { id, panelId, name, bytes: new Uint8Array(size), offset: 0, updatedAt: Date.now() })
    return { id }
  }

  private lookup(panelId: string, id: string): Transfer {
    this.prune()
    const entry = this.entries.get(id)
    if (!entry || entry.panelId !== panelId) throw new ErdaError('附件传输已失效，请重新选择文件。')
    return entry
  }

  chunk(panelId: string, id: string, offset: number, data: string): null {
    const entry = this.lookup(panelId, id)
    const length = Math.min(attachmentChunkSize, entry.bytes.length - entry.offset)
    if (offset !== entry.offset || length <= 0 || typeof data !== 'string' || data.length !== Math.ceil(length / 3) * 4
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
      throw new ErdaError('附件分段无效，请重新选择文件。')
    }
    const decoded = atob(data)
    if (decoded.length !== length) throw new ErdaError('附件分段不完整，请重新选择文件。')
    for (let i = 0; i < decoded.length; i++) entry.bytes[offset + i] = decoded.charCodeAt(i)
    entry.offset += length
    entry.updatedAt = Date.now()
    return null
  }

  take(panelId: string, id: string): Transfer {
    const entry = this.lookup(panelId, id)
    if (entry.offset !== entry.bytes.length) throw new ErdaError('附件未传完整，未上传到 Erda。')
    this.entries.delete(id)
    return entry
  }

  discard(panelId: string, id: string): null {
    if (this.entries.get(id)?.panelId === panelId) this.entries.delete(id)
    return null
  }
}
