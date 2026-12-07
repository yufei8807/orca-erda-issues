import { assert, test } from 'orca/testing'
import { agentSessionState, listWorkspaceSessions } from './session-api.mjs'

const sessionId = '10ae58d0-7c98-4430-a5fb-b414d1dab9a0'
const address = `orca_session_id:${sessionId}`

test('lists sessions through the scoped Orca CLI and ignores other hosts and workspaces', async () => {
  const workspaceId = 'identity:remote-workspace'
  const canonical = 'repo::/remote'
  const workspace = { id: canonical, hostId: 'local' }
  const row = { kind: 'chat', hostId: 'local', worktreeId: canonical, workspace: 'Remote', agent: 'codex', orcaSessionId: address }
  const calls: string[][] = []
  const sessions = await listWorkspaceSessions(workspaceId, 'paired-fixture', async (args, _timeout, environment) => {
    assert.equal(environment, 'paired-fixture')
    calls.push(args)
    if (args[0] === 'worktree') return { ok: true, result: { worktree: workspace } }
    return { ok: true, result: { agents: [row, { ...row, hostId: 'other' }, { ...row, worktreeId: 'other' }] } }
  })
  assert.deepEqual(calls, [['worktree', 'show', '--worktree', workspaceId], ['agent', 'list', '--worktree', workspaceId]])
  assert.deepEqual(sessions, [{ sessionId, surface: 'chat', agent: 'codex', title: 'codex', workspaceId: canonical, workspaceName: 'Remote' }])
})

test('performs an exact session lookup on the original Orca server', async () => {
  assert.equal(await agentSessionState(sessionId, 'paired-fixture', async (args, _timeout, environment) => {
    assert.deepEqual(args, ['agent', 'show', '--id', address])
    assert.equal(environment, 'paired-fixture')
    return { ok: false, error: { code: 'agent_unknown' } }
  }), 'deleted')
})

test('a session with no open panes still exists and must keep send protection', async () => {
  assert.equal(await agentSessionState(address, 'local', async args => {
    assert.deepEqual(args, ['agent', 'show', '--id', address])
    return { ok: true, result: { orcaSessionId: sessionId, kind: 'chat', places: [] } }
  }), 'present')
})

test('an unavailable or inconclusive lookup is not session deletion', async () => {
  for (const code of ['agent_unavailable', 'agent_invalid_id', 'runtime_unavailable']) {
    assert.equal(await agentSessionState(sessionId, 'local', async () => ({ ok: false, error: { code } })), 'unknown')
  }
  assert.equal(await agentSessionState(sessionId, 'local', async () => { throw new Error('timed out') }), 'unknown')
  assert.equal(await agentSessionState(sessionId, 'local', async () => ({ ok: true, result: {} })), 'unknown')
  assert.equal(await agentSessionState('--another-flag value', 'local', async () => ({ ok: false, error: { code: 'agent_unknown' } })), 'unknown')
})
