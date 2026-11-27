import { assert, test } from 'orca/testing'
import { sanitizeModelOptions, modelLaunchArgs } from './model-options.mjs'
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

test('passes selected model and effort to direct-send and draft launches, and keeps defaults omitted', () => {
  const input = { workspaceId: 'ws', agent: 'claude', prompt: 'task', model: 'provider/model[1m]', effort: 'high' }
  assert.deepEqual(modelLaunchArgs(input), ['--model', 'provider/model[1m]', '--effort', 'high'])
  assert.ok(agentLaunchArgs(input).includes('--prompt=task'))
  assert.deepEqual(draftLaunchArgs(input), ['launch', '--agent', 'claude', '--worktree', 'ws', '--surface', 'chat', '--focus',
    '--model', 'provider/model[1m]', '--effort', 'high'])
  assert.deepEqual(modelLaunchArgs({}), [])
  assert.throws(() => modelLaunchArgs({ effort: 'high' }), /先选择模型/)
})
