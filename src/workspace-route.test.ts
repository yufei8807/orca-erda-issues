import { assert, test } from 'orca/testing'
import { workspaceRoute } from './workspace-route'

test('copies the exact workspace address and never derives an environment from host metadata', async () => {
  const route = await workspaceRoute('identity:fixture', async (args, _timeout, environment) => {
    if (args[0] === 'environment') return { ok: true, result: { environments: [{ id: 'paired-id' }] } }
    if (environment === 'paired-id') {
      assert.deepEqual(args, ['worktree', 'show', '--worktree', 'id:repo::/remote'])
      return { ok: true, result: { worktree: { hostId: 'local', address: { environment: 'paired-id', worktree: 'identity:remote' } } } }
    }
    assert.equal(environment, 'local')
    assert.deepEqual(args, ['worktree', 'show', '--worktree', 'identity:fixture'])
    return { ok: true, result: { worktree: { id: 'repo::/remote', hostId: 'runtime:paired-id',
      address: { environment: 'local', worktree: 'identity:fixture' } } } }
  })
  assert.deepEqual(route, { id: 'identity:remote', environment: 'paired-id', hostId: 'local' })

  const runtimeIdRoute = await workspaceRoute('identity:runtime', async (args, _timeout, environment) => {
    if (args[0] === 'environment') return { ok: true, result: { environments: [{ id: 'paired-id', runtimeId: 'runtime-id' }] } }
    if (environment === 'paired-id') return { ok: true, result: { worktree: {
      hostId: 'local', address: { environment, worktree: 'identity:runtime' } } } }
    return { ok: true, result: { worktree: { id: 'repo::/remote', hostId: 'runtime:runtime-id',
      address: { environment: 'local', worktree: 'identity:runtime' } } } }
  })
  assert.deepEqual(runtimeIdRoute, { id: 'identity:runtime', environment: 'paired-id', hostId: 'local' })

  const directRemote = await workspaceRoute('identity:remote', async (args, _timeout, environment) => {
    if (args[0] === 'environment') return { ok: true, result: { environments: [{ id: 'paired-id' }, { id: 'offline' }] } }
    assert.deepEqual(args, ['worktree', 'show', '--worktree', 'identity:remote'])
    if (environment === 'offline') throw new Error('unavailable')
    if (environment === 'local') return { ok: false, error: { code: 'selector_not_found' } }
    return { ok: true, result: { worktree: { hostId: 'local', address: { environment, worktree: 'identity:remote' } } } }
  })
  assert.deepEqual(directRemote, { id: 'identity:remote', environment: 'paired-id', hostId: 'local' })

  await assert.rejects(workspaceRoute('identity:fixture', async () => ({ ok: true, result: {
    worktree: { hostId: 'runtime:guess', address: null, addressUnavailable: 'not-paired' },
  } })), /不会回退到本机/)
})
