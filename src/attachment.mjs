// Keep base64 chunks below Orca's 1 MiB JSON request limit.
export const attachmentChunkSize = 512 * 1024
export const attachmentLimit = 20 * 1024 * 1024 - 1
const mimeByExtension = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' }

export function rasterMime(name) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase()
  return ext && Object.hasOwn(mimeByExtension, ext) ? mimeByExtension[ext] : ''
}

export function attachmentPath(url) {
  const match = /^(?:https:\/\/erda\.cloud)?(\/api\/files\/[A-Za-z0-9_-]{1,128})$/.exec(url)
  return match?.[1] ?? ''
}

export function attachmentMarkdown({ name, url, image }) {
  const path = attachmentPath(url)
  if (!path) throw new Error('Erda 未返回可用的附件链接。')
  const label = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[&<>\[\]\\_*!|`~]/g, char => `&#${char.charCodeAt(0)};`)
  return `${image ? '!' : ''}[${label}](${path})`
}

function base64(bytes) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(binary)
}

export async function uploadDescriptionFile(request, file) {
  if (!file.size || file.size > attachmentLimit) throw new Error('文件不能为空，大小须小于 20 MiB。')
  const { id } = await request('erda.attachment.begin', { name: file.name, size: file.size })
  let completed = false
  try {
    for (let offset = 0; offset < file.size; offset += attachmentChunkSize) {
      const bytes = new Uint8Array(await file.slice(offset, offset + attachmentChunkSize).arrayBuffer())
      await request('erda.attachment.chunk', { id, offset, data: base64(bytes) })
    }
    const result = await request('erda.attachment.finish', { id })
    completed = true
    return attachmentMarkdown(result)
  } finally {
    if (!completed) await request('erda.attachment.discard', { id }).catch(() => {})
  }
}
