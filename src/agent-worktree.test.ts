import { assert, test } from 'orca/testing'
import { agentWorktreeState, availableWorktreeRepos, createAgentWorktree, requireWorktreeRepo, worktreeRepos } from './agent-worktree'

const repo = { id: 'srm-local', kind: 'git', path: '/example/hfhfz/srm', displayName: 'srm' }
const folder = { repoId: 'folder-workspace:fixture', path: '/example/hfhfz', hostId: 'local', address: { environment: 'local' } }

test('a folder lists only its registered Git subrepos, never a same-name repo elsewhere or the aggregate root', () => {
  const choices = worktreeRepos(folder, [repo, { ...repo, id: 'other', path: '/elsewhere/srm' },
    { ...repo, id: 'root', path: folder.path }, { ...repo, id: 'folder', kind: 'folder' },
    { ...repo, id: 'remote-same-path', executionHostId: 'ssh:fixture' }, { ...repo, id: 'legacy-ssh', connectionId: 'fixture' }])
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

test('remote repo discovery and creation stay on the exact runtime and never fall back on a failed connection', async () => {
  const environment = 'paired-fixture'
  const calls: { args: string[]; environment?: string }[] = []
  const run = async (args: string[], _timeout: number, target?: string) => {
    calls.push({ args, environment: target })
    if (args[1] === 'show') return { ok: true, result: { worktree: { ...folder, address: { environment, worktree: args.includes('id:new-remote') ? 'identity:new-remote' : 'remote-ws' } } } }
    if (args[0] === 'repo') return { ok: true, result: { repos: [repo, { ...repo, id: 'elsewhere', path: '/other/srm' }] } }
    return { ok: true, result: { worktree: { id: 'new-remote', displayName: 'erda-77' } } }
  }
  const choices = await availableWorktreeRepos('remote-ws', environment, run)
  assert.equal(choices.length, 1)
  assert.equal(choices[0].environment, environment)
  await createAgentWorktree(choices[0], '77', run)
  assert.equal(calls.length, 4)
  assert.ok(calls.every(call => call.environment === environment))
  let attempts = 0
  await assert.rejects(availableWorktreeRepos('remote-ws', environment, async (_args, _timeout, target) => {
    attempts++; assert.equal(target, environment); return { ok: false, error: { code: 'runtime_unavailable' } }
  }), /不会改用本机/)
  assert.equal(attempts, 1)
  assert.equal(await agentWorktreeState('remote-ws', async (_args, _timeout, target) => {
    assert.equal(target, environment); return { ok: false, error: { code: 'runtime_unavailable' } }
  }, environment), 'unknown')
})

test('SSH workspaces use only ready host-qualified project setups, not local repo list', async () => {
  const hostId = 'ssh:fixture'
  const calls: string[][] = []
  const choices = await availableWorktreeRepos('ssh-ws', 'local', async args => {
    calls.push(args)
    if (args[1] === 'show') return { ok: true, result: { worktree: { ...folder, hostId } } }
    assert.deepEqual(args, ['project', 'setups', '--host', hostId])
    return { ok: true, result: { setups: [
      { ...repo, id: 'setup-ssh', repoId: repo.id, hostId, setupState: 'ready', projectId: 'git:fixture' },
      { ...repo, id: 'local-same-path', repoId: 'local', hostId: 'local', setupState: 'ready' },
      { ...repo, id: 'pending', repoId: 'pending', hostId, setupState: 'pending' },
    ] } }
  })
  assert.equal(choices.length, 1)
  assert.equal(choices[0].hostId, hostId)
  assert.equal(choices[0].projectSetupId, 'setup-ssh')
  const created = await createAgentWorktree(choices[0], '77', async args => {
    if (args[1] === 'show') return { ok: true, result: { worktree: { id: 'ssh-raw', hostId, address: { environment: 'local', worktree: 'identity:ssh-created' } } } }
    assert.ok(args.includes('--project-host-setup') && args.includes('setup-ssh'))
    assert.ok(!args.includes('--repo'))
    return { ok: true, result: { worktree: { id: 'ssh-raw', address: { worktree: 'identity:ssh-created' } } } }
  })
  assert.equal(created.id, 'identity:ssh-created')
  assert.equal(calls.length, 2)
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
  assert.equal(await agentWorktreeState('folder:remote', async () => missing, 'local', 'ssh:fixture'), 'unknown')
  assert.equal(await agentWorktreeState(id, async () => { throw Error('timeout') }), 'unknown')
  assert.equal(await agentWorktreeState(id, async () => ({ ok: false })), 'unknown')
  assert.equal(await agentWorktreeState(id, async () => ({ ok: false, error: { code: 'selector_ambiguous' } })), 'unknown')
  for (const snapshot of [{ ...inventory, truncated: true }, { ...inventory, totalCount: 2 },
    { ...inventory, hostScope: { hostIds: ['local'], omittedHostIds: ['remote'] } }]) {
    assert.equal(await agentWorktreeState(id, async args => args[1] === 'show' ? missing : { ok: true, result: snapshot }), 'unknown')
  }
})
