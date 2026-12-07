import { issueMarkdown, safeLink } from './markdown.mjs'
import { readCreateInput, renderCreateFields } from './creation.mjs'
import { createMemberPicker } from './member-picker.mjs'
import { uploadDescriptionFile } from './attachment.mjs'

const $ = id => document.getElementById(id)
const assigneePicker = createMemberPicker($('assignee-picker'), { label: '处理人', name: 'assignee', empty: '全部处理人', disabled: true })
const priorityNames = new Map([['URGENT', '紧急'], ['HIGH', '高'], ['NORMAL', '中'], ['LOW', '低']])
const severityNames = new Map([['FATAL', 'P0 致命'], ['SERIOUS', 'P1 严重'], ['NORMAL', 'P2 一般'], ['SLIGHT', 'P3 轻微'], ['SUGGEST', 'P4 建议']])
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
function date(value) {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) && timestamp > 0 ? dateFormat.format(timestamp) : ''
}
const text = (id, value) => { $(id).textContent = value }
let config, item, destination, batch, lastLaunch, projectContextConfig, membersConfig
let page = 1, search = '', filter = 'active', tab = 'BUG', assignee = '', busy = false, mode = 'settings'
let membersReady = false
let creation, creationUrl = ''
let worktreeChoices = []
let modelChoices = [], modelsReady = false
const agentModelPicks = new Map()
let launchCheck, pendingLaunchCheck = false
const newIssueTypes = ['REQUIREMENT', 'TASK', 'BUG']
const typeNames = new Map([['BUG', '缺陷'], ['TASK', '任务'], ['REQUIREMENT', '需求'], ['EPIC', '史诗'], ['TICKET', '工单']])
const typeLabel = type => typeNames.get(type) ?? type
const tabs = [...$('issue-tabs').querySelectorAll('[role=tab]')]
const PAGE = 20, BATCH = 100

class RequestError extends Error {}
async function request(name, data) {
  const result = await window.orca.plugin.request(name, data, { timeoutMs: 110_000 })
  if (!result.ok) throw new RequestError(result.error)
  return result.value
}
function feedback(message = '', error = false) {
  text('feedback', message)
  $('feedback').dataset.error = error
}
function buttons() {
  const total = Math.max(1, Math.ceil((batch?.total ?? 0) / PAGE))
  for (const button of document.querySelectorAll('button')) button.disabled = busy
  $('previous').disabled = busy || page <= 1
  $('next').disabled = busy || page >= total
  $('start').disabled = busy || !item?.workingTarget || !item.updatedAt
  const noAgentTarget = busy || !destination || !$('agent').value || !item?.updatedAt || ($('new-worktree').checked && !$('worktree-repo').value)
  $('new-worktree').disabled = busy || !destination
  $('worktree-repo').disabled = busy || !worktreeChoices.length
  $('agent-model').disabled = busy || !modelsReady
  $('agent-effort').disabled = busy || !modelsReady || !$('agent-model').value || !modelChoices.find(row => row.id === $('agent-model').value)?.efforts.length
  $('refresh-models').disabled = busy || !destination || !$('agent').value
  $('dispatch').disabled = noAgentTarget || lastLaunch?.id === item?.id && lastLaunch?.blockSend === true
  $('draft').disabled = noAgentTarget
  $('show-session-link').disabled = busy || !destination || !item
  $('link-session').disabled = busy || !$('session-candidate').value
  $('resolve').disabled = busy || !item?.target || !item.updatedAt || !$('confirm').checked
  $('filter').disabled = busy || !batch
  assigneePicker.disabled = busy || !membersReady
  for (const input of $('create-fields').querySelectorAll('.member-picker input[role=combobox]')) input.disabled = busy
}
async function run(action) {
  if (busy) return
  busy = true
  buttons()
  feedback()
  try { await action() }
  catch (error) { feedback(error instanceof Error ? error.message : '操作未完成，请重试。', true) }
  finally {
    busy = false
    buttons()
    if (pendingLaunchCheck) { pendingLaunchCheck = false; void syncLaunchState() }
  }
}
function showProject() {
  const active = config
  $('project-context').hidden = !active?.configured
  if (projectContextConfig !== active) text('project-name', '')
  projectContextConfig = active
  text('project-id', active?.configured ? `项目 ID ${active.project}` : '')
  if (!active?.configured) return
  // Project metadata must not delay or block reading issues.
  void request('erda.project').then(project => {
    if (config === active && project.org === active.org && project.project === active.project && project.name) text('project-name', project.name)
  }).catch(() => {})
}
function view(next) {
  mode = next
  for (const id of ['settings', 'queue', 'item', 'creation']) $(id).hidden = id !== next
  $('settings-toggle').hidden = !config?.configured || next === 'creation'
  if (next !== 'queue') showCreateMenu(false)
  text('settings-toggle', next === 'settings' ? '返回' : '连接设置')
}
function option(value, label) { return new Option(label, value) }
async function loadMembers() {
  const active = config
  if (!active?.configured) return
  const status = $('members-status')
  if (membersConfig !== active) {
    membersConfig = active
    membersReady = false
    assigneePicker.value = assignee
    assigneePicker.setMembers([])
  }
  if (!membersReady) { status.textContent = '正在读取处理人…'; status.hidden = false }
  try {
    const members = await request('erda.members')
    if (config !== active) return
    assigneePicker.setMembers(members)
    membersReady = true
    status.hidden = true
  } catch {
    if (config !== active) return
    status.textContent = '处理人列表读取失败，刷新列表可重试。'
    status.hidden = false
  } finally { buttons() }
}
function showCreateMenu(open) {
  const button = $('new-issue')
  const choices = $('create-types')
  choices.hidden = tab !== 'ALL' || !open
  if (tab === 'ALL') {
    button.setAttribute('aria-controls', choices.id)
    button.setAttribute('aria-expanded', String(!choices.hidden))
  } else {
    button.removeAttribute('aria-controls')
    button.removeAttribute('aria-expanded')
  }
}
function renderTabs() {
  showCreateMenu(false)
  text('new-issue', tab === 'ALL' ? '新建 ▾' : '新建')
  for (const button of tabs) {
    const active = button.dataset.tab === tab
    button.setAttribute('aria-selected', String(active))
    button.tabIndex = active ? 0 : -1
    if (active) $('issue-results').setAttribute('aria-labelledby', button.id)
  }
}
async function loadList(next = 1, refresh = false) {
  const key = JSON.stringify([tab, filter, search, assignee])
  const wanted = Math.ceil(next * PAGE / BATCH)
  if (!batch || refresh || batch.page !== wanted || batch.key !== key) {
    const criteria = { tab, state: filter, query: search, assignee }
    let result = await request('erda.list', { ...criteria, page: wanted })
    next = Math.min(next, Math.max(1, Math.ceil(result.total / PAGE)))
    const valid = Math.ceil(next * PAGE / BATCH)
    if (valid !== wanted) result = await request('erda.list', { ...criteria, page: valid })
    batch = { ...result, key }
  }
  page = next
  renderList()
}
const statusTones = new Map([
  ['WORKING', 'active'], ['TESTING', 'active'], ['RESOLVED', 'done'], ['DONE', 'done'],
  ['REOPEN', 'attention'], ['REOPENED', 'attention'], ['CLOSED', 'muted'], ['WONTFIX', 'muted'], ['DUP', 'muted'],
])
function renderStatus(node, state) {
  node.textContent = state.name
  node.dataset.tone = statusTones.get(state.kind) ?? 'neutral'
}
function renderList() {
  if (!batch) return
  renderTabs()
  $('filter').replaceChildren(option('active', '未完成 / 未关闭'), option('all', '全部状态'), ...batch.states.map(s =>
    option(s.id, tab === 'ALL' && s.issueType ? `${typeLabel(s.issueType)} · ${s.name}` : s.name)))
  $('filter').value = filter
  const offset = (page - 1) * PAGE - (batch.page - 1) * BATCH
  const rows = batch.issues.slice(offset, offset + PAGE)
  const results = $('results')
  results.replaceChildren(...rows.map(row => {
    const entry = document.createElement('li')
    const button = document.createElement('button')
    const heading = document.createElement('span')
    heading.className = 'ticket-heading'
    heading.textContent = row.title
    const chip = document.createElement('span')
    chip.className = 'status-chip'
    renderStatus(chip, row.state)
    const meta = document.createElement('span')
    meta.className = 'ticket-meta'
    const identity = document.createElement('span')
    identity.className = 'ticket-id'
    identity.textContent = tab === 'ALL' && row.type ? `${typeLabel(row.type)} #${row.id}` : `#${row.id}`
    meta.append(identity, chip)
    if (row.priority) {
      const priority = document.createElement('span')
      priority.className = 'ticket-priority'
      priority.dataset.priority = row.priority
      priority.textContent = `优先级 ${priorityNames.get(row.priority) ?? row.priority}`
      meta.append(priority)
    }
    const updated = date(row.updatedAt)
    if (updated) {
      const time = document.createElement('time')
      time.dateTime = row.updatedAt
      time.textContent = `更新 ${updated}`
      meta.append(time)
    }
    button.append(heading, meta)
    button.onclick = () => run(() => openIssue(row.id))
    entry.append(button)
    return entry
  }))
  const label = tab === 'ALL' ? '事项' : typeLabel(tab)
  if (!rows.length) text('results', `没有符合筛选的${label}。`)
  const pages = Math.max(1, Math.ceil(batch.total / PAGE))
  text('total', `${batch.total} 条${label}`)
  text('page', `${page} / ${pages}`)
  $('paging').hidden = pages === 1
}
function renderDescription(issue) {
  const body = $('description')
  body.innerHTML = issueMarkdown(issue.content || '这条缺陷没有描述。', issue.url)
  const pending = []
  for (const frame of body.querySelectorAll('[data-image-id]')) {
    const { imageId, alt } = frame.dataset
    pending.push(async () => {
      if (item !== issue || !frame.isConnected) return
      try {
        const { src } = await request('erda.images', { id: issue.id, imageId })
        if (item !== issue || !frame.isConnected) return
        if (!/^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(src)) throw new Error('图片格式无效。')
        const image = document.createElement('img')
        image.alt = alt || 'Erda 缺陷截图'
        image.onerror = () => { frame.textContent = '图片无法显示，请打开 Erda 原单。' }
        image.src = src
        frame.replaceChildren(image)
      } catch (error) { frame.textContent = error instanceof Error ? error.message : '图片读取失败，请打开 Erda 原单。' }
    })
  }
  for (let index = 0; index < Math.min(2, pending.length); index++) {
    void (async () => { for (let i = index; i < pending.length; i += 2) await pending[i]() })()
  }
}
function renderMetadata(issue) {
  const rows = [
    ['优先级', priorityNames.get(issue.priority) ?? issue.priority],
    ['严重程度', severityNames.get(issue.severity) ?? issue.severity],
    ['负责人', issue.assignee], ['创建人', issue.creator],
    ['创建时间', date(issue.createdAt)], ['更新时间', date(issue.updatedAt)],
    ['计划开始', date(issue.planStartedAt)], ['计划完成', date(issue.planFinishedAt)],
    ['实际开始', date(issue.startTime)], ['实际完成', date(issue.finishTime)],
    ['标签', issue.labels?.join('、')],
  ]
  const nodes = rows.flatMap(([label, value]) => {
    if (!value) return []
    const term = document.createElement('dt')
    const definition = document.createElement('dd')
    term.textContent = label
    definition.textContent = value
    return [term, definition]
  })
  $('metadata').replaceChildren(...nodes)
  $('metadata').hidden = !nodes.length
}
function renderIssue(next) {
  item = next
  text('issue-id', `${typeLabel(next.type ?? 'BUG')} #${next.id}`)
  renderStatus($('status'), next.state)
  $('start').hidden = !next.workingTarget || !next.updatedAt
  text('title', next.title)
  renderMetadata(next)
  const finalLabel = next.target?.name ?? (['BUG', 'TICKET'].includes(next.type ?? 'BUG') ? '已解决' : '已完成')
  text('resolve', `标记为${finalLabel}`)
  text('resolve-status', ['RESOLVED', 'DONE'].includes(next.state.kind) ? `Erda 已标记为${next.state.name}。`
    : next.target ? '' : `当前状态或账号没有可用的「${finalLabel}」操作。`)
  $('resolve-form').hidden = !next.target || !next.updatedAt
  $('evidence').value = ''
  $('confirm').checked = false
  text('receipt', lastLaunch?.id === next.id ? lastLaunch.message : '')
  $('manual-draft').hidden = true
  $('draft-text').value = ''
  $('linked-sessions').replaceChildren()
  $('session-link-form').hidden = true
  $('session-candidate').replaceChildren()
  text('sessions-status', '正在读取关联会话…')
  renderDescription(next)
  view('item')
}
async function syncLaunchState() {
  if (busy) { pendingLaunchCheck = true; return }
  if (launchCheck) return launchCheck
  const previous = lastLaunch
  if (!previous) return
  const { worktreeId, sessionId, environment, hostId } = previous.receipt
  if (!worktreeId && !(previous.blockSend && sessionId)) return
  launchCheck = (async () => {
    // A failed lookup must not unlock sending or mask deletion confirmed by the other lookup.
    const [worktree, session] = await Promise.allSettled([
      worktreeId && request('erda.worktree-state', { id: worktreeId, environment, hostId }),
      previous.blockSend && sessionId && request('erda.session-state', { sessionId, environment }),
    ])
    const worktreeDeleted = worktree.status === 'fulfilled' && worktree.value === 'deleted'
    const sessionDeleted = session.status === 'fulfilled' && session.value === 'deleted'
    if ((!worktreeDeleted && !sessionDeleted) || lastLaunch !== previous) return
    lastLaunch = null
    if (item?.id !== previous.id) return
    text('receipt', worktreeDeleted ? '原 Worktree 已删除，可以重新选择工作区并发送。' : '原会话已删除，可以重新发送。')
    if (worktreeDeleted) resetWorktree()
    buttons()
  })().finally(() => { launchCheck = null })
  return launchCheck
}
window.addEventListener('focus', () => { void syncLaunchState() })
document.addEventListener('visibilitychange', () => { if (!document.hidden) void syncLaunchState() })
window.orca.on?.('workspace.removed', () => { void syncLaunchState() })
window.orca.on?.('workspace.changed', () => { void syncLaunchState() })
async function loadSessions() {
  const active = item
  if (!active) return
  try {
    const links = await request('erda.sessions', { id: active.id })
    if (item !== active) return
    const states = { present: '', deleted: '工作区已删除', unknown: '工作区状态未确认' }
    const rows = links.map(link => {
      const row = document.createElement('li')
      const heading = document.createElement('span')
      heading.className = 'session-heading'
      heading.textContent = `${link.agent} · ${link.mode === 'draft' ? '草稿' : link.mode === 'manual' ? '手动关联' : '已发送'}`
      const detail = document.createElement('span')
      detail.className = 'session-info'
      detail.textContent = [link.workspaceName, link.environment && link.environment !== 'local' ? '远程服务器' : '', date(link.createdAt), states[link.workspaceState]].filter(Boolean).join(' · ')
      const open = document.createElement('button')
      open.className = 'workflow-action'
      open.type = 'button'
      open.textContent = '打开原会话'
      open.onclick = () => run(async () => {
        await request('erda.session-open', { id: active.id, linkId: link.id })
        text('sessions-status', '已打开原会话，未重复发送事项。')
      })
      row.append(heading, detail, open)
      return row
    })
    $('linked-sessions').replaceChildren(...rows)
    text('sessions-status', rows.length ? '' : '暂无关联会话')
  } catch (error) {
    if (item === active) text('sessions-status', error instanceof Error ? error.message : '关联读取失败，请刷新会话。')
  }
}
$('refresh-sessions').onclick = () => run(async () => {
  pendingLaunchCheck = true
  await loadSessions()
})
$('show-session-link').onclick = () => run(async () => {
  if (!destination || !item) return
  const candidates = await request('erda.session-candidates', { workspaceId: destination.id, environment: destination.environment, hostId: destination.hostId })
  $('session-candidate').replaceChildren(option('', '选择会话'), ...candidates.map(row => option(row.sessionId, `${row.agent} · ${row.title}`)))
  $('session-link-form').hidden = false
  text('sessions-status', candidates.length ? '' : '当前工作区没有可关联的会话。')
})
$('session-candidate').onchange = buttons
$('session-link-form').onsubmit = event => {
  event.preventDefault()
  void run(async () => {
    if (!item || !destination || !$('session-candidate').value) return
    await request('erda.session-link', { id: item.id, workspaceId: destination.id, environment: destination.environment, hostId: destination.hostId, sessionId: $('session-candidate').value })
    $('session-link-form').hidden = true
    await loadSessions()
  })
}
function resetWorktree() {
  $('new-worktree').checked = false
  $('worktree-target').hidden = $('worktree-note').hidden = true
  worktreeChoices = []
  $('worktree-repo').replaceChildren()
}
function showWorktreeTarget(message = '') {
  const enabled = $('new-worktree').checked
  $('worktree-target').hidden = !enabled || !worktreeChoices.length
  $('worktree-note').hidden = !enabled || !message
  text('worktree-note', message)
}
async function loadWorktreeChoices() {
  worktreeChoices = []
  $('worktree-repo').replaceChildren(option('', '选择 Git 仓库'))
  showWorktreeTarget('正在读取 Git 仓库…')
  try {
    worktreeChoices = await request('erda.worktree-repos', { workspaceId: destination.id, environment: destination.environment, hostId: destination.hostId })
    if (worktreeChoices.length > 1 && (!destination.environment || destination.environment === 'local')
      && (!destination.hostId || destination.hostId === 'local')) $('worktree-repo').append(option(':auto', '自动定位子仓'))
    $('worktree-repo').append(...worktreeChoices.map(repo => option(repo.id, repo.base ? `${repo.name} · ${repo.base}` : repo.name)))
    if (worktreeChoices.length === 1) $('worktree-repo').value = worktreeChoices[0].id
    showWorktreeTarget(worktreeChoices.length ? worktreeChoices.length > 1 && (destination.hostId !== 'local' || destination.environment && destination.environment !== 'local')
      ? '远程工作区请选择子仓；不会在本机读取远程代码自动定位。' : '' : '目标服务器没有可用的 Git 仓库。请先在对应 Orca 注册子仓，或取消新建。')
  } catch (error) { showWorktreeTarget(error instanceof Error ? error.message : '读取仓库失败，请刷新目标。') }
}
$('new-worktree').onchange = () => {
  if ($('new-worktree').checked) void run(loadWorktreeChoices)
  else { showWorktreeTarget(); buttons() }
}
$('worktree-repo').onchange = () => {
  showWorktreeTarget($('worktree-repo').value === ':auto' ? '只读匹配事项里的代码线索；没有唯一结果时不会创建。' : '')
  buttons()
}
function rememberModelPick() {
  agentModelPicks.set(`${destination?.environment ?? 'local'}:${destination?.id}:${$('agent').value}`, { model: $('agent-model').value, effort: $('agent-effort').value })
}
function showEfforts(preferred) {
  const row = modelChoices.find(model => model.id === $('agent-model').value)
  $('agent-effort').replaceChildren(option('', '沿用模型配置'), ...(row?.efforts ?? []).map(e => option(e.id, e.name)))
  $('agent-effort').value = preferred === '' ? '' : row?.efforts.some(e => e.id === preferred) ? preferred : row?.defaultEffort ?? ''
}
async function loadModels() {
  modelsReady = false
  modelChoices = []
  const workspaceId = destination?.id
  const environment = destination?.environment
  const hostId = destination?.hostId
  const agent = $('agent').value
  $('agent-model').replaceChildren(option('', '沿用 Orca 配置'))
  $('agent-effort').replaceChildren(option('', '沿用模型配置'))
  text('model-status', '正在读取模型…')
  if (!workspaceId || !agent) { text('model-status', '请先选择 Agent 和工作区'); return }
  try {
    const result = await request('erda.models', { workspaceId, environment, hostId, agent })
    if (destination?.id !== workspaceId || destination?.environment !== environment || $('agent').value !== agent) return
    modelChoices = result.models
    const pick = agentModelPicks.get(`${environment ?? 'local'}:${workspaceId}:${agent}`) ?? result
    $('agent-model').append(...modelChoices.map(row => option(row.id, row.name)))
    $('agent-model').value = modelChoices.some(row => row.id === pick.model) ? pick.model : ''
    showEfforts(pick.effort)
    modelsReady = true
    text('model-status', modelChoices.length ? '' : '远程模型目录不可用；将沿用远程 Orca 配置。')
  } catch (error) { text('model-status', error instanceof Error ? error.message : '模型读取失败，请刷新。') }
}
$('agent-model').onchange = () => { showEfforts(); rememberModelPick(); buttons() }
$('agent-effort').onchange = rememberModelPick
$('refresh-models').onclick = () => run(loadModels)
async function workspace() {
  resetWorktree()
  destination = null
  try {
    destination = await request('erda.workspace')
    if ($('agent').value) await loadModels()
  }
  finally {
    text('workspace', destination ? `工作区：${destination.name}${destination.hostId && destination.hostId !== 'local' || destination.environment && destination.environment !== 'local' ? ' · 远程' : ''}` : '请打开要修复代码的工作区')
    pendingLaunchCheck = true
  }
}
async function openIssue(id) {
  pendingLaunchCheck = true
  renderIssue(await request('erda.detail', { id }))
  await loadSessions()
  destination = null
  resetWorktree()
  const [target, agents] = await Promise.all([request('erda.workspace'), request('erda.agents')])
  destination = target
  text('workspace', `工作区：${target.name}${target.hostId && target.hostId !== 'local' || target.environment && target.environment !== 'local' ? ' · 远程' : ''}`)
  const previous = $('agent').value
  $('agent').replaceChildren(...agents.map(agent => option(agent.id, agent.name)))
  if (agents.some(agent => agent.id === previous)) $('agent').value = previous
  else if (agents.some(agent => agent.default)) $('agent').value = agents.find(agent => agent.default).id
  if (!agents.length) text('receipt', '未找到已安装的 Agent。')
  await loadModels()
}
$('settings-toggle').onclick = () => run(async () => { view(mode === 'settings' ? 'queue' : 'settings') })
$('settings').onsubmit = event => {
  event.preventDefault()
  void run(async () => {
    const password = $('password').value
    $('password').value = ''
    config = await request('erda.configure', { org: $('org').value.trim(), project: $('project').value.trim(), account: $('account').value, password })
    showProject()
    $('account').value = ''
    item = batch = lastLaunch = null
    $('query').value = search = ''
    filter = 'active'
    tab = 'BUG'
    assignee = ''
    renderTabs()
    void loadMembers()
    view('queue')
    await loadList()
  })
}
async function switchTab(next) {
  if (busy || tab === next) return
  await run(async () => {
    const previous = { tab, filter }
    tab = next
    filter = next === 'ALL' ? 'all' : 'active'
    renderTabs()
    try { await loadList() } catch (error) {
      ({ tab, filter } = previous)
      renderTabs()
      throw error
    }
  })
  if (document.activeElement === document.body || tabs.includes(document.activeElement)) {
    tabs.find(button => button.dataset.tab === tab)?.focus()
  }
}
for (const [index, button] of tabs.entries()) {
  button.onclick = () => switchTab(button.dataset.tab)
  button.onkeydown = event => {
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft'
      ? (index - 1 + tabs.length) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
    if (next !== -1) { event.preventDefault(); void switchTab(tabs[next].dataset.tab) }
  }
}
function applyFilters() {
  return run(async () => {
    const previous = { search, filter, assignee }
    search = $('query').value.trim()
    filter = $('filter').value || filter
    assignee = assigneePicker.value
    try { await loadList() } catch (error) {
      ({ search, filter, assignee } = previous)
      $('filter').value = filter
      assigneePicker.value = assignee
      throw error
    }
  })
}
$('search-form').onsubmit = event => { event.preventDefault(); void applyFilters() }
$('filter').onchange = applyFilters
$('assignee-picker').addEventListener('member-change', applyFilters)
$('refresh').onclick = () => run(async () => { showProject(); void loadMembers(); await loadList(page, true) })
function wireAttachments() {
  const picker = $('attachment-files')
  const description = $('create-description')
  const status = $('attachment-status')
  picker.onchange = () => {
    const files = [...picker.files]
    picker.value = ''
    if (!files.length) return
    void run(async () => {
      let cursor = description.selectionEnd
      let uploaded = 0
      const failed = []
      description.readOnly = true
      status.dataset.error = 'false'
      try {
        for (const [index, file] of files.entries()) {
          status.textContent = `正在上传 ${index + 1}/${files.length}…`
          try {
            // Leave room for the escaped filename and the longest Erda file path.
            if (description.value.length + file.name.length * 7 + 150 > description.maxLength) {
              throw new Error('描述剩余空间不足。')
            }
            const markdown = await uploadDescriptionFile(request, file)
            const before = description.value.slice(0, cursor)
            const after = description.value.slice(cursor)
            const prefix = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
            const suffix = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n'
            const snippet = `${prefix}${markdown}${suffix}`
            description.setRangeText(snippet, cursor, cursor, 'end')
            cursor += snippet.length
            uploaded++
          } catch (error) { failed.push(`${file.name}：${error instanceof Error ? error.message : '上传失败'}`) }
        }
      } finally { description.readOnly = false }
      status.dataset.error = String(failed.length > 0)
      status.textContent = [uploaded ? `已插入 ${uploaded} 个附件。` : '', ...failed].filter(Boolean).join(' ')
    })
  }
}
function openCreation(type) {
  return run(async () => {
    const form = await request('erda.create-form', { type })
    renderCreateFields($('create-fields'), form)
    wireAttachments()
    creation = form
    creationUrl = ''
    text('creation-title', `新建${typeLabel(type)}`)
    text('create-submit', `创建${typeLabel(type)}`)
    $('creation-notice').hidden = true
    $('create-form').hidden = false
    view('creation')
    $('create-form').elements.namedItem('title').focus()
  })
}
$('new-issue').onclick = () => {
  if (tab !== 'ALL') return openCreation(tab)
  showCreateMenu($('create-types').hidden)
  if (!$('create-types').hidden) $('create-types').querySelector('button').focus()
}
for (const button of $('create-types').querySelectorAll('[data-create]')) {
  button.onclick = () => { if (tab === 'ALL' && newIssueTypes.includes(button.dataset.create)) void openCreation(button.dataset.create) }
}
$('create-control').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('create-types').hidden) {
    event.preventDefault()
    showCreateMenu(false)
    $('new-issue').focus()
  }
})
document.addEventListener('click', event => { if (!$('create-control').contains(event.target)) showCreateMenu(false) })
$('create-back').onclick = () => run(async () => {
  creation = null
  $('create-fields').replaceChildren()
  view('queue')
  if (!batch) await loadList()
})
$('create-web').onclick = () => {
  if (creation) void window.orca.shell.openExternal(`https://erda.cloud/${config.org}/dop/projects/${config.project}/issues/all?tab=${creation.type}`)
}
$('create-link').onclick = () => { if (creationUrl.startsWith('https://erda.cloud/')) void window.orca.shell.openExternal(creationUrl) }
$('create-form').onsubmit = event => {
  event.preventDefault()
  void run(async () => {
    if (!creation || $('create-form').hidden) return
    const input = readCreateInput($('create-form'), creation)
    let result
    try { result = await request('erda.create', input) }
    catch (error) {
      // A worker-returned validation error is safe to correct. A lost bridge response is not.
      if (error instanceof RequestError) throw error
      result = { status: 'unknown', url: `https://erda.cloud/${config.org}/dop/projects/${config.project}/issues/all?tab=${creation.type}` }
    }
    creationUrl = result.url
    $('create-form').hidden = true
    const label = typeLabel(creation.type)
    text('creation-message', result.status === 'created'
      ? `已创建${label} #${result.id}。${result.warning ?? ''}`
      : '未能确认创建结果。请先打开 Erda 核对是否已生成事项，避免重复提交。')
    $('creation-notice').hidden = false
    batch = null
  })
}
$('previous').onclick = () => run(() => loadList(page - 1))
$('next').onclick = () => run(() => loadList(page + 1))
$('back').onclick = () => run(async () => { item = null; view('queue'); if (!batch) await loadList(page) })
$('detail-refresh').onclick = () => run(() => openIssue(item.id))
$('refresh-workspace').onclick = () => run(workspace)
$('agent').onchange = () => run(loadModels)
$('original').onclick = () => {
  if (item?.url.startsWith('https://erda.cloud/')) void window.orca.shell.openExternal(item.url)
}
$('description').addEventListener('click', event => {
  const link = event.target.closest?.('a[href]')
  if (!link) return
  event.preventDefault()
  const url = safeLink(link.getAttribute('href'), item?.url)
  if (url) void window.orca.shell.openExternal(url)
})
function agentTarget() {
  const repoId = $('worktree-repo').value
  if ($('new-worktree').checked && !repoId) throw new Error('请先选择要新建 Worktree 的 Git 仓库。')
  return { id: item.id, updatedAt: item.updatedAt, workspaceId: destination.id,
    environment: destination.environment, hostId: destination.hostId, agent: $('agent').value,
    ...($('new-worktree').checked && { worktreeRepo: repoId }),
    ...($('agent-model').value && { model: $('agent-model').value }),
    ...($('agent-model').value && $('agent-effort').value && { effort: $('agent-effort').value }) }
}
$('draft').onclick = () => run(async () => {
  if (!destination || !item) return
  const result = await request('erda.draft', agentTarget())
  $('manual-draft').hidden = result.kind === 'filled'
  $('draft-text').value = result.kind === 'manual' ? result.prompt : ''
  const note = result.kind === 'filled' ? '已填入 Agent 编辑区，未发送。'
    : result.opened ? '已打开聊天，但未确认填入。请先检查编辑区，必要时复制下方草稿。'
    : '未确认打开聊天。可复制下方草稿到 Agent 编辑区，内容未自动发送。'
  const message = (result.worktree ? `已新建 Worktree「${result.worktree}」。${note}` : note) + (result.associationWarning ?? '')
  lastLaunch = { id: item.id, receipt: result, message, blockSend: false }
  text('receipt', message)
  if (result.worktree) resetWorktree()
  await loadSessions()
})
$('dispatch').onclick = () => run(async () => {
  if (!destination || !item) return
  const receipt = await request('erda.dispatch', agentTarget())
  $('manual-draft').hidden = true
  $('draft-text').value = ''
  const summary = receipt.delivered ? `已发送并打开${receipt.surface === 'chat' ? '聊天会话' : '终端'}。`
    : '已启动会话，但 Orca 未确认任务已送达。请先查看当前会话，避免重复发送。'
  const message = (receipt.worktree ? `已新建 Worktree「${receipt.worktree}」。${summary}` : summary) + (receipt.associationWarning ?? '')
  if (receipt.worktree) resetWorktree()
  lastLaunch = { id: item.id, receipt, message, blockSend: true }
  text('receipt', message)
  await loadSessions()
})
$('start').onclick = () => run(async () => {
  if (!item?.workingTarget) return
  const next = await request('erda.start', { id: item.id, updatedAt: item.updatedAt, state: item.state.id, target: item.workingTarget.id })
  renderIssue(next)
  batch = null
  feedback(`Erda 已确认状态为「${next.state.name}」。`)
})
$('confirm').onchange = buttons
$('resolve-form').onsubmit = event => {
  event.preventDefault()
  void run(async () => {
    if (!item?.target || !$('confirm').checked) return
    const next = await request('erda.resolve', { id: item.id, updatedAt: item.updatedAt, state: item.state.id,
      target: item.target.id, evidence: $('evidence').value, confirmed: true })
    renderIssue(next)
    batch = null
    feedback(`Erda 已确认状态为「${next.state.name}」。`)
  })
}
void run(async () => {
  config = await request('erda.config')
  showProject()
  $('org').value = config.org
  $('project').value = config.project
  view(config.configured ? 'queue' : 'settings')
  if (config.configured) { void loadMembers(); await loadList() }
})
