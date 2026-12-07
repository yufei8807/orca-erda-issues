import { assert, test } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import { SessionLinks } from './session-links'

test('persists exact issue/session associations across store instances, deduplicates, and isolates project keys', async () => {
  const data = new Map<string, JsonValue>()
  const storage = { get: async (key: string) => data.get(key) ?? null, set: async (key: string, value: JsonValue) => { data.set(key, value) } }
  const source = { org: 'fixture', project: '42' }
  const links = new SessionLinks(storage)
  const link = { sessionId: 'chat-1', surface: 'chat' as const, workspaceId: 'ws', workspaceName: 'Fixture', agent: 'claude', mode: 'draft' as const, title: 'Issue' }
  await links.add(source, '77', link)
  await links.add(source, '77', link)
  const restarted = new SessionLinks(storage)
  const entries = await restarted.list(source, '77')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].sessionId, 'chat-1')
  assert.ok(entries[0].createdAt)
  assert.deepEqual(await restarted.list({ ...source, project: '43' }, '77'), [])
  assert.deepEqual(await restarted.list({ ...source, org: 'other' }, '77'), [])
  await assert.rejects(restarted.get(source, '78', entries[0].id), /未与当前事项关联/)
  await links.add(source, '77', { ...link, sessionId: 'chat-2' })
  assert.equal((await restarted.list(source, '77')).length, 2)
  await links.add(source, '77', { ...link, environment: 'paired-fixture' })
  await links.add(source, '77', { ...link, environment: 'paired-fixture' })
  assert.equal((await restarted.list(source, '77')).length, 3)
  assert.equal((await restarted.list(source, '77'))[2].environment, 'paired-fixture')
})
