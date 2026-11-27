import { assert, test } from 'orca/testing'
import { createAgentWorktree, requireWorktreeRepo, worktreeRepos } from './agent-worktree'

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
