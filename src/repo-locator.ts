import type { Detail } from './protocol'
import type { LocalWorktreeRepo } from './agent-worktree'
import { readGit } from './git-evidence.mjs'

export const autoRepo = ':auto'
type Evidence = { repo: LocalWorktreeRepo; strong: string[]; related: string[] }

function unique(values: Iterable<string>, max: number): string[] { return [...new Set(values)].slice(0, max) }
const filespec = /(?:^|[\s`'"“‘（(：:])([\w@./-]+\.(?:tsx?|jsx?|vue|java|kt|go|py|xml|sql|proto|ya?ml|json|gradle|rs|cs))(?=$|[^\w./-])/gim
const routeSpec = /(?:^|[\s`'"(])(?:https?:\/\/[^\s/`'"()]+)?(\/(?:api|v\d+)\/[a-z\d_/-]+)(?=$|[^a-z\d_/-])/gim
// Keep tests, fixtures, deployment manifests and vendored dependencies from claiming ownership.
const auxiliary = /(?:^|\/)(?:tests?|__tests__|fixtures?|vendor|third_party|node_modules|docs?|generated-bridge)(?:\/|$)|(?:\.test\.|\.spec\.|_test\.go$)/i
const codeSuffix = /[A-Z][A-Za-z0-9]*(?:Controller|Service|Facade|Mapper|Repository|Page|Dialog|Modal|Handler|Client|Resolver|Endpoint|Listener|Provider|Registry)\b/g
const trackedSource = ['*.java', '*.kt', '*.ts', '*.tsx', '*.vue', '*.js', '*.jsx', '*.go', '*.py', '*.xml', '*.proto', '*.sql', '*.yaml', '*.yml']

export async function locateWorktreeRepo(issue: Pick<Detail, 'title' | 'content'>, repos: LocalWorktreeRepo[], signal?: AbortSignal, git = readGit): Promise<LocalWorktreeRepo> {
  if (repos.length === 1) return repos[0]
  if (!repos.length) throw new Error('没有可定位的 Git 子仓，请先在 Orca 注册子仓。')
  if (repos.some(repo => repo.environment && repo.environment !== 'local' || repo.hostId && repo.hostId !== 'local')) {
    throw new Error('远程工作区暂不支持读取代码自动定位；请手动选择子仓，不会访问本机同名路径。')
  }
  if (repos.length > 16) throw new Error('当前工作区子仓过多，请手动选择 Git 仓库。')
  const title = issue.title.slice(0, 511)
  const text = `${title}\n${issue.content.slice(0, 18_000)}`
  const fileRefs = unique(Array.from(text.matchAll(filespec), match => match[1].replace(/^(?:\.\/)+/, '')), 20)
  const routes = unique(Array.from(text.matchAll(routeSpec), match => match[1].replace(/\/$/, '')).filter(route => route.split('/').length >= 4), 16)
  const symbols = unique(text.match(codeSuffix) ?? [], 16)
  const phrases = unique(Array.from(text.matchAll(/[「『“]([\p{Script=Han}][\p{Script=Han}\w ]{3,23})[」』”]/gu), match => match[1])
    .concat(title.replace(/【[^】]*】/g, '').split(/[：:；;，,。/]/).map(part => part.trim()).filter(part => /^[\p{Script=Han}\w ]{5,24}$/u.test(part) && /\p{Script=Han}/u.test(part))), 6)
  const report: Evidence[] = []
  // Only Git trees are read. Do not execute project scripts, consult untracked files, or transmit source.
  for (let start = 0; start < repos.length; start += 4) {
    if (signal?.aborted) throw new Error('定位已取消。')
    const entries = await Promise.all(repos.slice(start, start + 4).map(async repo => {
      const ref = repo.base ? `refs/heads/${repo.base}` : 'HEAD'
      const files = (await git(repo.path, ['ls-tree', '-r', '--name-only', '-z', ref], signal)).split('\0').filter(Boolean)
      const strong: string[] = []
      const related: string[] = []
      for (const file of fileRefs) {
        const ownPath = file.startsWith(`${repo.name}/`) ? file.slice(repo.name.length + 1) : ''
        const match = files.find(path => (ownPath && path === ownPath) || path === file || path.endsWith(`/${file}`))
        if (match) strong.push(match)
      }
      for (const symbol of symbols) {
        const match = files.find(path => path.split('/').at(-1)?.split('.')[0] === symbol)
        if (match) strong.push(match)
      }
      const patterns = [...routes, ...phrases]
      if (patterns.length) {
        const matches = await git(repo.path, ['grep', '--no-textconv', '-I', '-F', '--no-color', '-n', '-m', '1',
          ...patterns.flatMap(pattern => ['-e', pattern]), ref, '--', ...trackedSource], signal)
        for (const line of matches.split('\n')) {
          const parsed = /^[^:]+:(.+?):\d+:(.*)$/.exec(line)
          if (!parsed) continue
          const [, path, content] = parsed
          if (auxiliary.test(path)) continue
          // A full path must end at a non-route character, not be a prefix of a different endpoint.
          if (routes.some(route => content.split(route).slice(1).some(tail => !/^[a-z\d_/-]/i.test(tail)))) strong.push(path)
          else if (phrases.some(phrase => content.includes(phrase))) related.push(path)
        }
      }
      return { repo, strong: unique(strong, 3), related: unique(related, 2) }
    }))
    report.push(...entries)
  }
  const matched = report.filter(row => row.strong.length || row.related.length)
  const definite = matched.filter(row => row.strong.length)
  if (definite.length === 1 && matched.length === 1) return definite[0].repo
  const evidence = matched.map(row => `${row.repo.name}（${unique([...row.strong, ...row.related], 2).map(path => path.split('/').at(-1)).join('、')}）`).join('、')
  if (matched.length > 1) throw new Error(`匹配到多个子仓：${evidence}。未创建 Worktree，请手动选择主仓。`)
  throw new Error(evidence ? `仅匹配到名称线索：${evidence}，不能确认改动范围。未创建 Worktree，请手动选择子仓。`
    : '没找到足以确定子仓的代码线索。未创建 Worktree，请补充接口路径、文件名或类名，或手动选择子仓。')
}
