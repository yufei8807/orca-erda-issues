import { assert, test } from 'orca/testing'
import { launchReceipt, openAgentDraft } from './launch.mjs'
import { emptyComposer } from './agent-draft.mjs'

test('only reports delivery if confirmed by Orca launch receipt', () => {
  const outcome = { kind: 'structured', handle: 'chat-1' }
  assert.deepEqual(launchReceipt({ ok: true, result: { outcome, prompt: { outcome: 'journaled' } } }),
    { handle: 'chat-1', surface: 'chat', delivered: true })
  assert.deepEqual(launchReceipt({ ok: true, result: { outcome: { kind: 'terminal', handle: 'term-1' },
    prompt: { outcome: 'not-delivered' } } }), { handle: 'term-1', surface: 'terminal', delivered: false })
  assert.equal(launchReceipt({ ok: true, result: { outcome: { ...outcome, sessionId: 'session-1' } } }).sessionId, 'session-1')
  assert.throws(() => launchReceipt({ ok: false, error: { data: { operationId: 'op-1' } } }), /勿直接重复发送/)
})

test('draft opens a blank chat and never supplies the actual prompt to the launch command', async () => {
  const input = { agent: 'claude', workspaceId: 'ws', prompt: '任务\n第二行' }
  const launch = async (args: string[]) => {
    assert.deepEqual(args, ['launch', '--agent', 'claude', '--worktree', 'ws', '--surface', 'chat', '--focus'])
    return { ok: true, result: { worktreeId: 'ws', outcome: { kind: 'structured', sessionId: 'session', handle: 'chat-1' } } }
  }
  let fills = 0
  const result = await openAgentDraft(input, undefined, launch, async (_cli, target, text) => {
    fills++
    assert.deepEqual(target, { worktreeId: 'ws', sessionId: 'session' })
    assert.equal(text, input.prompt)
    return true
  })
  assert.deepEqual(result, { kind: 'filled', sessionId: 'session', surface: 'chat', handle: 'chat-1' })
  assert.deepEqual(await openAgentDraft(input, undefined, launch, async () => false),
    { kind: 'manual', opened: true, prompt: input.prompt, sessionId: 'session', surface: 'chat', handle: 'chat-1' })
  assert.deepEqual(await openAgentDraft(input, undefined, async () => ({ ok: true, result: { outcome: { kind: 'terminal' } } }),
    async () => { fills++; return true }), { kind: 'manual', opened: false, prompt: input.prompt })
  assert.equal(fills, 1)
})

test('remote draft launches on its server but never touches a local composer or sends the prompt', async () => {
  const result = await openAgentDraft({ agent: 'claude', workspaceId: 'remote-ws', environment: 'paired-fixture', prompt: 'draft only' },
    undefined, async (args, _timeout, environment) => {
      assert.equal(environment, 'paired-fixture')
      assert.ok(!args.some(arg => arg.startsWith('--prompt')))
      return { ok: true, result: { worktreeId: 'remote-ws', outcome: { kind: 'structured', sessionId: 'remote-session', handle: 'remote-chat' } } }
    }, async () => { throw new Error('must never fill local editor') })
  assert.equal(result.kind, 'manual')
  assert.ok(result.kind === 'manual' && result.opened && result.prompt === 'draft only')
})

test('refuses filled and ambiguous accessibility editors', () => {
  const label = '随心输入，@ 引用文件，/ 使用命令'
  const row = `  8 text entry area (settable) ${label}`
  const state = { window: { id: 42 }, focusedElementId: 8, treeText: row }
  assert.deepEqual(emptyComposer(state), { id: 8, windowId: 42 })
  assert.equal(emptyComposer({ ...state, treeText: `${row} 不能覆盖` }), null)
  assert.equal(emptyComposer({ ...state, treeText: `${row}\n  9 text entry area (settable) ${label}` }), null)
  assert.equal(emptyComposer({ ...state, focusedElementId: 9 }), null)
  assert.deepEqual(emptyComposer({ ...state, focusedElementId: null, treeText: `  7 container, Text: 开始与 Claude 聊天\n${row}` }), { id: 8, windowId: 42 })
})
