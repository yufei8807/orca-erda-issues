import { assert, test } from 'orca/testing'
import { AttachmentStaging } from './attachment-staging'
import { attachmentChunkSize, attachmentLimit, attachmentMarkdown } from './attachment.mjs'
import { Erda } from './erda'
import { issueMarkdown } from './markdown.mjs'

test('attachment staging is bounded, belongs to one panel, and only yields complete files', () => {
  const staging = new AttachmentStaging()
  assert.throws(() => staging.begin('one', 'empty.png', 0), /大小/)
  assert.throws(() => staging.begin('one', 'huge.png', attachmentLimit + 1), /大小/)
  assert.throws(() => staging.begin('one', '../file.png', 15), /名称/)
  const size = attachmentChunkSize + 2
  const { id } = staging.begin('one', '截图.png', size)
  assert.throws(() => staging.take('one', id), /未传完整/)
  assert.throws(() => staging.chunk('other', id, 0, 'AAAA'), /失效/)
  const data = btoa('a'.repeat(attachmentChunkSize))
  assert.ok(JSON.stringify({ id, offset: 0, data }).length < 1024 * 1024)
  assert.throws(() => staging.chunk('one', id, 2, data), /分段无效/)
  staging.chunk('one', id, 0, data)
  assert.throws(() => staging.chunk('one', id, 0, data), /分段无效/)
  staging.chunk('one', id, attachmentChunkSize, btoa('bc'))
  const file = staging.take('one', id)
  assert.equal(file.bytes.length, size)
  assert.deepEqual([...file.bytes.slice(-3)], [97, 98, 99])
  assert.throws(() => staging.take('one', id), /失效/)
  const next = staging.begin('one', '另一个.txt', 1)
  staging.discard('one', next.id)
  assert.throws(() => staging.take('one', next.id), /失效/)
})

test('uploads multipart only to Erda with current session and validates its attachment links', async () => {
  let uploads = 0
  let returnedUrl = 'https://erda.cloud/api/files/abc-123'
  const client = new Erda({ org: 'example', project: '42', account: 'fixture', password: 'fixture' }, async (input, options) => {
    const url = new URL(String(input))
    const response = (data: unknown, cookie?: string) => new Response(JSON.stringify({ success: true, data }), {
      headers: cookie ? { 'Set-Cookie': cookie } : undefined,
    })
    if (url.hostname === 'iam.erda.cloud') return response({}, 'erda_iam=fixture')
    if (url.pathname.endsWith('/projects/42')) return response({ id: 42, displayName: 'Fixture' }, ['OPENAPI-CSRF-TOKEN', 'fixture'].join('='))
    assert.equal(url.href, 'https://erda.cloud/api/files?fileFrom=issue&public=false')
    assert.equal(options?.method, 'POST')
    assert.equal(options?.redirect, 'error')
    const headers = new Headers(options?.headers)
    assert.equal(headers.get('Cookie')?.includes('erda_iam=fixture'), true)
    assert.equal(headers.get('OPENAPI-CSRF-TOKEN'), 'fixture')
    assert.equal(headers.get('org'), 'example')
    assert.equal(headers.has('Content-Type'), false)
    assert.ok(options?.body instanceof FormData)
    const file = (options?.body as FormData).get('file') as File
    assert.equal(decodeURIComponent(file.name), uploads === 0 ? '截图 [1].png' : '说明.pdf')
    assert.equal(file.type, uploads === 0 ? 'image/png' : 'application/octet-stream')
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 3, 5])
    uploads++
    return response({ url: returnedUrl })
  })
  const bytes = new Uint8Array([1, 3, 5])
  const shot = await client.uploadAttachment('截图 [1].png', bytes)
  assert.deepEqual(shot, { name: '截图 [1].png', url: '/api/files/abc-123', image: true })
  assert.match(issueMarkdown(attachmentMarkdown(shot), 'https://erda.cloud/'), /data-image-id="abc-123"/)
  returnedUrl = 'https://untrusted.example/api/files/abc-123'
  await assert.rejects(client.uploadAttachment('说明.pdf', bytes), /附件链接/)
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(client.uploadAttachment('说明.pdf', bytes, cancelled.signal), /取消/)
  assert.equal(uploads, 2)
  assert.equal(attachmentMarkdown({ name: '说明.pdf', url: '/api/files/file-1', image: false }), '[说明.pdf](/api/files/file-1)')
})
