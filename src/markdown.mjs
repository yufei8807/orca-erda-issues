import { Marked } from './vendor/marked.mjs'

const escape = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const attachment = /^(?:https:\/\/erda\.cloud)?\/api\/files\/([A-Za-z0-9_-]{1,128})$/

export function safeLink(value, base) {
  try {
    const url = new URL(value, base)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export function issueMarkdown(source, base) {
  const parser = new Marked({ gfm: true, breaks: true, renderer: {
    html({ text }) { return escape(text) },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens)
      const url = safeLink(href, base)
      return url ? `<a href="${escape(url)}">${label}</a>` : label
    },
    image({ href, text }) {
      const match = attachment.exec(href)
      // The frame never loads a network URL from Issue content. The worker verifies the attachment against the Issue.
      return match ? `<span class="issue-image" data-image-id="${match[1]}" data-alt="${escape(text)}">正在读取截图…</span>`
        : `<span class="image-label">${escape(text || '外部图片')}（在 Erda 原单查看）</span>`
    },
  } })
  return parser.parse(source)
}
