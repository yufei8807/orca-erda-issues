import { assert, test } from 'orca/testing'
import { locateWorktreeRepo } from './repo-locator'

const repos = ['srm', 'iam', 'workflow'].map(name => ({ id: name, name, path: `/fixture/${name}`, base: 'feature/develop' }))
const trees: Record<string, string> = {
  '/fixture/srm': 'src/purchase/PurchaseOrderPage.tsx\0src/purchase/PurchaseController.java\0',
  '/fixture/iam': 'src/iam/RoleService.java\0',
  '/fixture/workflow': 'internal/flow.go\0',
}
const git = async (repo: string, args: string[]) => {
  assert.ok(args.includes('refs/heads/feature/develop'))
  if (args[0] === 'ls-tree') return trees[repo]
  assert.equal(args[0], 'grep')
  assert.ok(args.includes('--no-textconv'))
  if (args.includes('/api/pur/order/list')) {
    if (repo.endsWith('/srm')) return 'refs/heads/feature/develop:src/purchase/PurchaseOrderPage.tsx:8:client("/api/pur/order/list")\n'
    if (repo.endsWith('/iam')) return 'refs/heads/feature/develop:src/role.ts:24:client("/api/pur/order/list/detail")\n'
    return 'refs/heads/feature/develop:test/test-flow.ts:2:client("/api/pur/order/list")\n'
  }
  if (args.includes('分配默认权限') && repo.endsWith('/iam')) return 'refs/heads/feature/develop:src/iam/RoleService.java:20:// 分配默认权限\n'
  return ''
}

test('locates a unique exact source file, class, or API path without counting test fixtures and prefix collisions', async () => {
  for (const content of ['请检查 `srm/src/purchase/PurchaseOrderPage.tsx`。', '定位 PurchaseController。', '接口 `/api/pur/order/list`']) {
    assert.equal((await locateWorktreeRepo({ title: '操作异常', content }, repos, undefined, git)).id, 'srm')
  }
})

test('remote auto-location never opens server repository paths with local Git', async () => {
  await assert.rejects(locateWorktreeRepo({ title: 'PurchaseController', content: '' },
    repos.map(repo => ({ ...repo, environment: 'paired-fixture' })), undefined,
    async () => { throw new Error('local Git must not run') }), /远程工作区.*手动选择/)
})

test('requires a human choice for weak hints, cross-repo evidence, and missing evidence', async () => {
  await assert.rejects(locateWorktreeRepo({ title: '操作异常', content: '检查「分配默认权限」。' }, repos, undefined, git), /仅匹配到名称线索.*iam/)
  await assert.rejects(locateWorktreeRepo({ title: '跨仓改动', content: '查看 PurchaseController 和 RoleService。' }, repos, undefined, git), /匹配到多个子仓.*srm.*iam/)
  await assert.rejects(locateWorktreeRepo({ title: '暂不可重现', content: '' }, repos, undefined, git), /没找到足以确定/)
  await assert.rejects(locateWorktreeRepo({ title: '暂不可重现', content: '' }, repos, undefined, async () => { throw new Error('Git 证据读取失败') }), /读取失败/)
})
