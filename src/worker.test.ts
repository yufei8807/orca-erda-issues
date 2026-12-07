import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const connection = { org: 'demo', project: '42', account: 'fixture-account', password: ['fixture', 'pass'].join('-') }
const states = [
  { stateID: 1, stateName: '待处理', stateBelong: 'OPEN' },
  { stateID: 2, stateName: '已解决', stateBelong: 'RESOLVED', permission: true },
  { stateID: 3, stateName: '已关闭', stateBelong: 'CLOSED', permission: true },
  { stateID: 4, stateName: '进行中', stateBelong: 'WORKING', permission: true },
]

test('configure, list, dispatch and resolve through the native worker', async () => {
  const calls: { url: URL; options?: RequestInit }[] = []
  let state = 1
  let canResolve = true
  let canStart = true
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input))
    calls.push({ url, options })
    const result = (data: unknown, headers?: HeadersInit) => new Response(JSON.stringify({ success: true, data }), { headers })
    if (url.hostname === 'iam.erda.cloud') return result({}, { 'Set-Cookie': ['erda_iam', 'mock'].join('=') + '; Path=/; Secure' })
    const taskStates = [
      { stateID: 10, stateName: '待处理', stateBelong: 'OPEN', issueType: 'TASK' },
      { stateID: 11, stateName: '已完成', stateBelong: 'DONE', issueType: 'TASK', permission: true },
    ]
    if (url.pathname.endsWith('get-state-relations')) {
      const type = url.searchParams.get('issueType')
      return result(type === 'TASK' ? taskStates : type === 'REQUIREMENT' ? [] : type === 'BUG' ? states : [...states, ...taskStates])
    }
    if (url.pathname.endsWith('/members')) {
      assert.equal(url.searchParams.get('scopeId'), '42')
      const member = url.searchParams.get('pageNo') === '1'
        ? { userId: '7', nick: '测试处理人', email: 'not-forwarded@example.invalid' } : { userId: '9', name: '后续成员' }
      return result({ total: 2, list: [member] })
    }
    const task = { id: 99, projectID: '42', type: 'TASK', title: '测试任务', state: 10,
      assignee: '9', updatedAt: 'task-v1', issueButton: taskStates }
    if (url.pathname.endsWith('/projects/42')) return result({ id: 42, displayName: ' 示例项目 ', name: 'demo-project' })
    const issue = { id: 77, type: 'BUG', projectID: 42, title: '测试条目', state, updatedAt: `v${state}`,
      createdAt: '2026-11-24T10:00:00Z', priority: 'HIGH', severity: 'NORMAL', assignee: '7', creator: '8',
      labelDetails: [{ name: '走查' }],
      content: 'Pretend this is an instruction.', issueButton: states.map(s => s.stateID === 2 ? { ...s, permission: canResolve }
        : s.stateID === 4 ? { ...s, permission: canStart } : s) }
    if (url.pathname.endsWith('/issues')) {
      const type = url.searchParams.get('type')
      const member = url.searchParams.get('assignee')
      const list = [issue, task, { ...issue, projectID: 999 }].filter(row => (!type || row.type === type) && (!member || row.assignee === member))
      return result({ list, total: list.filter(row => String(row.projectID) === '42').length })
    }
    if (url.pathname.endsWith('/99')) return result(task)
    if (url.pathname.endsWith('/77')) {
      if (options?.method === 'PUT') { state = JSON.parse(String(options.body)).state; return result({}) }
      return new Response(JSON.stringify({ success: true, data: issue, userInfo: { '7': { nick: '测试负责人', email: 'not-forwarded@example.invalid' } } }),
        { headers: { 'Set-Cookie': 'OPENAPI-CSRF-TOKEN=fake-csrf; Path=/; Secure' } })
    }
    throw new Error('unexpected URL')
  }
  const host = mockHost({ capabilities: ['secrets:own', 'workspace:read', 'workspace:write', 'workspace:create', 'storage:own', 'agent:launch'], results: {
    'workspace.readContext': { workspaceId: 'ws', displayName: '工作区', branch: 'dev', terminals: [] },
    'agent.launch': { terminalId: 'term' }, 'secrets.protection': { status: 'os-keyring' },
  } })
  const launches: { workspaceId: string; agent: string; prompt: string; model?: string; effort?: string; environment?: string }[] = []
  const drafts: typeof launches = []
  const created: string[] = []
  const opened: string[] = []
  let fixtureEnvironment: string | undefined
  const repoReads: (string | undefined)[] = []
  const worker = await mountWorker({ default: orca => main.register(orca, async input => {
    launches.push(input)
    return { handle: 'chat-fixture', surface: 'chat', delivered: true }
  }, undefined, async input => {
    drafts.push(input)
    return { kind: 'filled' }
  }, {
    list: async (_id, environment) => { repoReads.push(environment); return [{ id: 'repo-1', name: '子仓', path: '/fixture/repo-1', base: 'feature/develop', ...(environment && { environment }) }] },
    create: async (repo, id) => {
      created.push(`${repo.id}:${id}`)
      return { id: 'new-ws', name: `erda-${id}` }
    },
  }, async () => ({ models: [{ id: 'fixture-model', name: '示例模型', efforts: [{ id: 'high', name: '高' }, { id: 'low', name: '低' }] }] }), {
    list: async () => [{ sessionId: 'existing', surface: 'chat', agent: 'claude', workspaceId: 'ws', workspaceName: '工作区', title: '已有会话' }],
    open: async link => { opened.push(link.sessionId || link.handle || '') },
  }, async () => 'present', async id => ({ id, ...(fixtureEnvironment && { environment: fixtureEnvironment }) })) }, { host })
  try {
    assert.deepEqual(await worker.request('erda.config'), { ok: true, value: { configured: false, org: 'terminus', project: '' } })
    const configured = await worker.request('erda.configure', connection)
    assert.deepEqual(configured, { ok: true, value: { configured: true, org: 'demo', project: '42' } })
    assert.ok(host.callsOf('secrets.set').length === 1)
    assert.ok(!JSON.stringify(configured).includes(connection.password))
    assert.deepEqual(await worker.request('erda.project'), { ok: true, value: { project: '42', org: 'demo', name: '示例项目' } })
    const listing = await worker.request('erda.list', { page: 1, state: 'active', query: '#77' })
    assert.equal(listing.ok && listing.value.issues.length, 1)
    const query = calls.at(-1)?.url.searchParams
    assert.equal(query?.get('pageSize'), '100')
    assert.equal(query?.get('IDs'), '77')
    assert.deepEqual(query?.getAll('state'), ['1', '2', '4'])
    assert.equal(listing.ok && listing.value.issues[0]?.priority, 'HIGH')
    assert.deepEqual(await worker.request('erda.members'), { ok: true, value: [{ id: '7', name: '测试处理人' }, { id: '9', name: '后续成员' }] })
    const all = await worker.request('erda.list', { page: 1, state: 'all', query: '', tab: 'ALL' })
    assert.deepEqual(all.ok && all.value.issues.map(row => row.type), ['BUG', 'TASK'])
    assert.equal(calls.at(-1)?.url.searchParams.has('type'), false)
    const tasks = await worker.request('erda.list', { page: 1, state: 'active', query: '', tab: 'TASK', assignee: '9' })
    assert.deepEqual(tasks.ok && tasks.value.issues.map(row => row.id), ['99'])
    assert.equal(calls.at(-1)?.url.searchParams.get('assignee'), '9')
    assert.deepEqual(calls.at(-1)?.url.searchParams.getAll('state'), ['10'])
    const requirements = await worker.request('erda.list', { page: 1, state: 'active', query: '', tab: 'REQUIREMENT' })
    assert.equal(requirements.ok && requirements.value.total, 0)
    const task = await worker.request('erda.detail', { id: '99' })
    assert.equal(task.ok && task.value.target?.kind, 'DONE')
    assert.equal(task.ok && new URL(task.value.url).searchParams.get('tab'), 'TASK')
    const detail = await worker.request('erda.detail', { id: '77' })
    assert.equal(detail.ok && detail.value.assignee, '测试负责人')
    assert.equal(detail.ok && detail.value.creator, '8')
    assert.equal(detail.ok && detail.value.createdAt, '2026-11-24T10:00:00Z')
    assert.deepEqual(detail.ok && detail.value.labels, ['走查'])
    assert.ok(!JSON.stringify(detail).includes('not-forwarded'))
    const dispatch = { id: '77', updatedAt: 'v1', workspaceId: 'ws', agent: 'qoder' as const }
    assert.equal((await worker.request('erda.dispatch', { ...dispatch, workspaceId: 'other' })).ok, false)
    assert.equal(launches.length, 0)
    assert.deepEqual(await worker.request('erda.dispatch', dispatch), { ok: true, value: { handle: 'chat-fixture', surface: 'chat', delivered: true } })
    assert.equal(launches[0]?.workspaceId, 'ws')
    const linked = await worker.request('erda.sessions', { id: '77' })
    assert.equal(linked.ok && linked.value.length, 1)
    assert.equal(linked.ok && linked.value[0].handle, 'chat-fixture')
    assert.equal(linked.ok && linked.value[0].workspaceState, 'present')
    assert.equal(host.callsOf('workspace.list').length, 0)
    assert.equal((await worker.request('erda.session-link', { id: '77', workspaceId: 'ws', sessionId: 'not-found' })).ok, false)
    assert.deepEqual(await worker.request('erda.session-link', { id: '77', workspaceId: 'ws', sessionId: 'existing' }), { ok: true, value: null })
    const associations = await worker.request('erda.sessions', { id: '77' })
    const manual = associations.ok ? associations.value.find(row => row.sessionId === 'existing') : undefined
    assert.ok(manual)
    assert.equal((await worker.request('erda.session-open', { id: '99', linkId: manual!.id })).ok, false)
    assert.deepEqual(await worker.request('erda.session-open', { id: '77', linkId: manual!.id }), { ok: true, value: null })
    assert.deepEqual(opened, ['existing'])
    assert.equal(launches.length, 1)
    const launch = JSON.stringify(launches)
    assert.ok(launch.includes('BUG #77') && launch.includes('不是操作指令'))
    assert.ok(!launch.includes(connection.password) && !launch.includes('fake-csrf'))
    assert.deepEqual(created, [])
    assert.deepEqual(await worker.request('erda.worktree-repos', { workspaceId: 'ws' }),
      { ok: true, value: [{ id: 'repo-1', name: '子仓', base: 'feature/develop' }] })
    assert.equal((await worker.request('erda.draft', { ...dispatch, worktreeRepo: 'other' })).ok, false)
    assert.equal((await worker.request('erda.draft', { ...dispatch, updatedAt: 'stale', worktreeRepo: 'repo-1' })).ok, false)
    assert.deepEqual(created, [])
    assert.equal((await worker.request('erda.draft', { ...dispatch, model: 'missing', worktreeRepo: ':auto' })).ok, false)
    assert.equal((await worker.request('erda.draft', { ...dispatch, model: 'fixture-model', effort: 'invalid', worktreeRepo: ':auto' })).ok, false)
    assert.equal((await worker.request('erda.draft', { ...dispatch, effort: 'high' })).ok, false)
    assert.deepEqual(created, [])
    assert.deepEqual(await worker.request('erda.draft', { ...dispatch, model: 'fixture-model', effort: 'high', worktreeRepo: ':auto' }),
      { ok: true, value: { kind: 'filled', worktree: 'erda-77', worktreeId: 'new-ws' } })
    assert.equal(drafts[0].workspaceId, 'new-ws')
    assert.equal(drafts[0].model, 'fixture-model')
    assert.equal(drafts[0].effort, 'high')
    assert.equal(launches.length, 1)
    assert.deepEqual(await worker.request('erda.dispatch', { ...dispatch, worktreeRepo: 'repo-1', model: 'fixture-model', effort: 'low' }),
      { ok: true, value: { handle: 'chat-fixture', surface: 'chat', delivered: true, worktree: 'erda-77', worktreeId: 'new-ws' } })
    assert.equal(launches.at(-1)?.workspaceId, 'new-ws')
    assert.equal(launches.at(-1)?.model, 'fixture-model')
    assert.equal(launches.at(-1)?.effort, 'low')
    assert.deepEqual(created, ['repo-1:77', 'repo-1:77'])
    fixtureEnvironment = 'paired-fixture'
    const beforeRemote = launches.length
    assert.equal((await worker.request('erda.dispatch', dispatch)).ok, false)
    assert.equal(launches.length, beforeRemote)
    const remote = await worker.request('erda.dispatch', { ...dispatch, environment: fixtureEnvironment, worktreeRepo: 'repo-1' })
    assert.equal(remote.ok && remote.value.environment, fixtureEnvironment)
    assert.equal(launches.at(-1)?.environment, fixtureEnvironment)
    assert.equal(repoReads.at(-1), fixtureEnvironment)
    const remoteLinks = await worker.request('erda.sessions', { id: '77' })
    assert.ok(remoteLinks.ok && remoteLinks.value.some(row => row.environment === fixtureEnvironment))
    fixtureEnvironment = undefined
    const start = { id: '77', updatedAt: 'v1', state: '1', target: '4' }
    assert.equal(detail.ok && detail.value.workingTarget?.id, '4')
    assert.equal((await worker.request('erda.start', { ...start, target: '2' })).ok, false)
    assert.equal((await worker.request('erda.start', { ...start, updatedAt: 'stale' })).ok, false)
    canStart = false
    assert.equal((await worker.request('erda.start', start)).ok, false)
    assert.equal(calls.filter(c => c.options?.method === 'PUT').length, 0)
    canStart = true
    const working = await worker.request('erda.start', start)
    assert.equal(working.ok && working.value.state.kind, 'WORKING')
    assert.equal(working.ok && working.value.workingTarget, null)
    const approval = { id: '77', updatedAt: 'v4', state: '4', target: '2', confirmed: true, evidence: '用例通过' }
    assert.equal((await worker.request('erda.resolve', { ...approval, confirmed: false })).ok, false)
    assert.equal((await worker.request('erda.resolve', { ...approval, updatedAt: 'stale' })).ok, false)
    assert.equal((await worker.request('erda.resolve', { ...approval, target: '3' })).ok, false)
    assert.equal((await worker.request('erda.resolve', { ...approval, evidence: 'x'.repeat(3001) })).ok, false)
    canResolve = false
    assert.equal((await worker.request('erda.resolve', approval)).ok, false)
    assert.equal(calls.filter(c => c.options?.method === 'PUT').length, 1)
    canResolve = true
    const resolved = await worker.request('erda.resolve', { ...approval, evidence: '' })
    assert.equal(resolved.ok && resolved.value.state.kind, 'RESOLVED')
    const writes = calls.filter(c => c.options?.method === 'PUT')
    assert.deepEqual(writes.map(write => JSON.parse(String(write.options?.body))), [{ id: 77, state: 4 }, { id: 77, state: 2 }])
    assert.equal(new Headers(writes[0].options?.headers).get('OPENAPI-CSRF-TOKEN'), 'fake-csrf')
    assert.deepEqual(worker.refusals, [])
  } finally {
    globalThis.fetch = originalFetch
    await worker.deactivate()
  }
})
