import { assert, test } from 'orca/testing'
import { readModelCatalog, sanitizeModelOptions, modelLaunchArgs } from './model-options.mjs'
import { agentLaunchArgs, draftLaunchArgs } from './launch.mjs'

test('uses live model IDs and per-model reasoning options without forwarding account descriptions', () => {
  const options = sanitizeModelOptions({ models: [
    { id: 'provider/model', label: '模型', description: 'private account name', defaultEffort: 'high', efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
    { id: 'provider/basic', label: '基础', efforts: [{ value: 'ultracode' }] },
  ] }, { model: 'provider/model', effort: 'high' }, (_model, effort) => effort !== 'ultracode')
  assert.deepEqual(options, { models: [
    { id: 'provider/model', name: '模型', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
    { id: 'provider/basic', name: '基础', efforts: [] },
  ], model: 'provider/model', effort: 'high' })
  assert.ok(!JSON.stringify(options).includes('private account name'))
})

test('uses Orca defaults only when a paired model catalog is explicitly unsupported', async () => {
  const request = { agent: 'codex', worktree: 'identity:remote' }
  const refused = { call: async () => ({ ok: false, error: { code: 'structured_agent_session_unsupported' } }) }
  assert.equal(await readModelCatalog(refused, request, 'paired-fixture'), null)
  assert.equal(await readModelCatalog(refused, request, 'local'), undefined)

  const unsupported = { call: async () => { throw Object.assign(new Error('unsupported'), { code: 'structured_agent_session_unsupported' }) } }
  assert.equal(await readModelCatalog(unsupported, request, 'paired-fixture'), null)
  const wrapped = { call: async () => { throw Object.assign(new Error('structured_agent_session_unsupported'), { code: 'runtime_error' }) } }
  assert.equal(await readModelCatalog(wrapped, request, 'paired-fixture'), null)
  const offline = { call: async () => { throw Object.assign(new Error('connection lost'), { code: 'runtime_error' }) } }
  await assert.rejects(readModelCatalog(offline, request, 'paired-fixture'), /connection lost/)
})

test('waits once for a cold or expired remote catalog on the same workspace', async () => {
  const request = { agent: 'codex', worktree: 'identity:remote' }
  for (const progress of [{ listingInProgress: true }, { waitExpired: true }]) {
    const calls: Record<string, unknown>[] = []
    const ready = { listingInProgress: false, models: [{ id: 'remote-model' }] }
    const result = await readModelCatalog({ call: async (method, params) => {
      assert.equal(method, 'agentSession.modelCatalog')
      calls.push(params)
      return { ok: true, result: calls.length === 1 ? progress : ready }
    } }, request, 'paired-fixture')
    assert.deepEqual(calls, [request, { ...request, waitForListing: true }])
    assert.equal(result, ready)
  }
})

test('passes selected model and effort to direct-send and draft launches, and keeps defaults omitted', () => {
  const input = { workspaceId: 'ws', agent: 'claude', prompt: 'task', model: 'provider/model[1m]', effort: 'high' }
  assert.deepEqual(modelLaunchArgs(input), ['--model', 'provider/model[1m]', '--effort', 'high'])
  assert.ok(agentLaunchArgs(input).includes('--prompt=task'))
  assert.deepEqual(draftLaunchArgs(input), ['launch', '--agent', 'claude', '--worktree', 'ws', '--surface', 'chat', '--focus',
    '--model', 'provider/model[1m]', '--effort', 'high'])
  assert.deepEqual(modelLaunchArgs({}), [])
  assert.throws(() => modelLaunchArgs({ effort: 'high' }), /先选择模型/)
})
