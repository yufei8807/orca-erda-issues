import { assert, test } from 'orca/testing'
import { agentWorktreeState, createAgentWorktree, requireWorktreeRepo, worktreeRepos } from './agent-worktree'

const repo = { id: 'srm-local', kind: 'git', path: '/example/hfhfz/srm', displayName: 'srm' }
const folder = { repoId: 'folder-workspace:fixture', path: '/example/hfhfz', hostId: 'local', address: { environment: 'local' } }

test('a folder lists only its registered Git subrepos, never a same-name repo elsewhere or the aggregate root', () => {
  const choices = worktreeRepos(folder, [repo, { ...repo, id: 'other', path: '/elsewhere/srm' },
    { ...repo, id: 'root', path: folder.path }, { ...repo, id: 'folder', kind: 'folder' }])
  assert.deepEqual(choices, [{ id: 'srm-local', name: 'srm', path: repo.path, base: 'feature/develop', branchPrefix: 'feature/yufei/' }])
  assert.throws(() => requireWorktreeRepo(choices, 'other'), /不在当前工作区/)
  assert.deepEqual(worktreeRepos({ ...folder, hostId: 'ssh:example' }, [repo]), [])
  assert.deepEqual(worktreeRepos({ ...folder, repoId: repo.id, path: '/example/some-worktree' }, [repo]), choices)
})

test('worktree creation uses a verified repo, does not send a prompt or run setup, and never retries an uncertain creation', async () => {
  const target = requireWorktreeRepo(worktreeRepos(folder, [repo]), repo.id)
  const calls: string[][] = []
  const result = await createAgentWorktree(target, '77', async args => {
    calls.push(args)
    return { ok: true, result: { worktree: { id: 'new-id', displayName: 'erda-77' } } }
  })
  assert.deepEqual(calls, [['worktree', 'create', '--name', 'erda-77', '--repo', 'id:srm-local', '--no-parent', '--setup', 'skip',
    '--base-branch', 'feature/develop', '--branch', 'feature/yufei/erda-77']])
  assert.deepEqual(result, { id: 'new-id', name: 'erda-77' })
  let attempted = 0
  await assert.rejects(createAgentWorktree(target, '78', async () => { attempted++; throw Error('lost reply') }), /避免重复创建/)
  assert.equal(attempted, 1)
})

test('resolves raw workspace and identity selectors, and includes native folders', async () => {
  for (const id of ['repo::/worktree', 'identity:wt2:local:instance', 'folder:fixture']) {
    assert.equal(await agentWorktreeState(id, async args => {
      assert.deepEqual(args, ['worktree', 'show', '--worktree', id])
      return { ok: true, result: { worktree: { id: 'canonical' } } }
    }), 'present')
  }
})

test('only confirms deletion from exact not-found plus complete local inventory, not a failed or ambiguous lookup', async () => {
  const id = 'repo::/deleted'
  const inventory = { worktrees: [{ id: 'repo::/present', hostId: 'local', identity: { key: 'wt2:local:present' } }],
    totalCount: 1, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
  const missing = { ok: false, error: { code: 'selector_not_found' } }
  const run = async (args: string[]) => args[1] === 'show' ? missing : { ok: true, result: inventory }
  assert.equal(await agentWorktreeState(id, run), 'deleted')
  assert.equal(await agentWorktreeState('identity:wt2:local:present', run), 'present')
  assert.equal(await agentWorktreeState('folder:deleted', async () => missing), 'deleted')
  assert.equal(await agentWorktreeState(id, async () => { throw Error('timeout') }), 'unknown')
  assert.equal(await agentWorktreeState(id, async () => ({ ok: false })), 'unknown')
  assert.equal(await agentWorktreeState(id, async () => ({ ok: false, error: { code: 'selector_ambiguous' } })), 'unknown')
  for (const snapshot of [{ ...inventory, truncated: true }, { ...inventory, totalCount: 2 },
    { ...inventory, hostScope: { hostIds: ['local'], omittedHostIds: ['remote'] } }]) {
    assert.equal(await agentWorktreeState(id, async args => args[1] === 'show' ? missing : { ok: true, result: snapshot }), 'unknown')
  }
})
