import { assert, test } from 'orca/testing'
import { Erda } from './erda'
import type { CreateInput } from './protocol'

test('loads each Erda create form and safely writes base data and project properties', async () => {
  const writes: { path: string; body: Record<string, unknown>; csrf: string | null }[] = []
  let behavior = 'success'
  const bugEnv = { propertyID: 9, displayName: '环境', propertyType: 'Select', required: true,
    values: [12], enumeratedValues: [{ id: 11, name: '测试' }, { id: 12, name: '生产' }] }
  const client = new Erda({ org: 'example', project: '42', account: 'fixture', password: 'fixture' }, async (input, options) => {
    const url = new URL(String(input)), path = url.pathname.replace('/api/example', '')
    const reply = (data: unknown, cookie = '') => new Response(JSON.stringify({ success: true, data }), {
      headers: cookie ? { 'Set-Cookie': cookie } : undefined,
    })
    if (url.hostname === 'iam.erda.cloud') return reply({}, 'erda_iam=fixture')
    if (options?.method === 'POST') {
      writes.push({ path, body: JSON.parse(String(options.body)), csrf: new Headers(options.headers).get('OPENAPI-CSRF-TOKEN') })
      if (path === '/issues' && behavior === 'unknown') throw new Error('connection lost')
      if (path === '/issues/actions/create-property-instance' && behavior === 'partial') return new Response('', { status: 500 })
      return reply('77')
    }
    if (path === '/projects/42') return reply({ id: 42, orgId: 3 }, ['OPENAPI-CSRF-TOKEN', 'fixture-token'].join('='))
    if (path === '/users/me') return reply({ id: '7', email: 'never-forward' })
    if (path === '/members') return reply({ total: 1, list: [{ userId: '7', nick: '测试用户' }] })
    if (path === '/iterations') return reply({ total: 1, list: [{ id: 2, title: '迭代' }] })
    if (path === '/labels') return reply({ total: 1, list: [{ name: '测试' }] })
    if (path === '/issues/actions/get-properties') {
      assert.equal(url.searchParams.get('orgID'), '3')
      assert.equal(url.searchParams.get('scopeID'), '42')
      return reply(url.searchParams.get('propertyIssueType') === 'BUG' ? [bugEnv] : [])
    }
    if (path === '/issues/action/get-stage') return reply([url.searchParams.get('issueType') === 'BUG'
      ? { value: '代码开发', name: '代码开发' } : { value: 'dev', name: '开发' }])
    throw new Error('Unexpected path')
  })
  const bug = await client.createForm('BUG')
  assert.match(bug.content, /期望结果/)
  assert.deepEqual(bug.fields[0].defaults, ['12'])
  assert.equal(bug.assignee, '7')
  assert.ok(!JSON.stringify(bug).includes('never-forward'))
  assert.equal((await client.createForm('TASK')).content, '')
  assert.match((await client.createForm('REQUIREMENT')).content, /意向用户/)
  assert.equal(writes.length, 0)
  const draft: CreateInput = { type: 'BUG', title: ' 测试缺陷 ', content: bug.content, assignee: '7', stage: '代码开发', estimate: '1d 2h',
    priority: 'NORMAL', complexity: 'NORMAL', severity: 'NORMAL', iteration: '', startDate: '', endDate: '', labels: ['测试'], fields: { '9': ['12'] }, confirmed: true }
  await assert.rejects(client.create({ ...draft, confirmed: false }), /确认/)
  await assert.rejects(client.create({ ...draft, estimate: '0h' }), /预估/)
  await assert.rejects(client.create({ ...draft, stage: '' }), /引入源/)
  await assert.rejects(client.create({ ...draft, fields: {} }), /环境/)
  assert.equal(writes.length, 0)
  const created = await client.create(draft)
  assert.equal(created.status, 'created')
  assert.equal(writes[0].path, '/issues')
  assert.equal(writes[0].csrf, 'fixture-token')
  assert.deepEqual(writes[0].body.issueManHour, { estimateTime: 600, remainingTime: 600 })
  assert.equal(writes[0].body.bugStage, '代码开发')
  assert.equal(writes[0].body.iterationID, -1)
  assert.equal(writes[0].body.owner, '7')
  assert.equal(writes[0].body.title, '测试缺陷')
  assert.deepEqual(writes[1].body, { orgID: 3, projectID: 42, issueID: 77, property: [{ propertyID: 9, propertyType: 'Select', required: true, values: [12] }] })
  await client.create({ ...draft, type: 'TASK', stage: 'dev', fields: {}, iteration: '2' })
  assert.equal(writes[2].body.taskType, 'dev')
  assert.equal(writes[2].body.iterationID, 2)
  assert.ok(!Object.hasOwn(writes[2].body, 'severity'))
  await client.create({ ...draft, type: 'REQUIREMENT', stage: '', estimate: '', fields: {} })
  assert.ok(!Object.hasOwn(writes[3].body, 'issueManHour'))
  behavior = 'partial'
  const partial = await client.create(draft)
  assert.equal(partial.status, 'created')
  assert.match(partial.status === 'created' ? partial.warning ?? '' : '', /不要重复新建/)
  behavior = 'unknown'
  assert.equal((await client.create(draft)).status, 'unknown')
  assert.deepEqual(writes.slice(4).map(write => write.path), ['/issues', '/issues/actions/create-property-instance', '/issues'])
})
