import type { Approval, CreateField, CreateForm, CreateInput, CreateResult, CreateType, Detail, IssueTab, IssueType, Member, Project, Queue, State, Transition, UploadedAttachment } from './protocol'
import { attachmentLimit, attachmentPath, rasterMime } from './attachment.mjs'

const ORIGIN = 'https://erda.cloud'
const IAM = 'https://iam.erda.cloud'
const CSRF = 'OPENAPI-CSRF-TOKEN'
const PAGE_SIZE = 100

export type Credentials = Project & { account: string; password: string }
export class ErdaError extends Error {
  constructor(message: string, readonly status = 0) { super(message) }
}

export function issueId(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ErdaError('项目或缺陷编号无效。')
  }
  return value
}

export function projectConfig(value: unknown): Credentials {
  if (!value || typeof value !== 'object') throw new ErdaError('请填写 Erda 连接信息。')
  const { org, project, account, password } = value as Credentials
  if (typeof org !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(org) || typeof account !== 'string'
      || !account.trim() || account.length > 256 || typeof password !== 'string' || !password || password.length > 512) {
    throw new ErdaError('请填写有效的机构标识、账号和密码。')
  }
  return { org, project: issueId(project), account: account.trim(), password }
}

const issueTypes = new Set<string>(['BUG', 'TASK', 'REQUIREMENT', 'EPIC', 'TICKET'])
const issueTabs = new Set<string>(['ALL', 'BUG', 'TASK', 'REQUIREMENT'])
type RawState = { stateID: number | string; stateName: string; stateBelong: string; issueType?: IssueType; permission?: boolean }
type RawIssue = { id: number | string; projectID: number | string; type: string; title: string; state: number | string;
  updatedAt?: string; createdAt?: string; planStartedAt?: string; planFinishedAt?: string; startTime?: string; finishTime?: string;
  priority?: string; severity?: string; assignee?: string; creator?: string; labelDetails?: { name?: string }[];
  content?: string; issueButton?: RawState[] }
type Envelope<T> = { success?: boolean; data?: T; userInfo?: Record<string, { nick?: string; name?: string }> }
const stringValue = (value: unknown): string => typeof value === 'string' ? value : ''
function stateOf(s: RawState): State {
  return { id: String(s.stateID), name: s.stateName, kind: s.stateBelong, ...(s.issueType && { issueType: s.issueType }) }
}

const descriptionTemplates: Record<CreateType, string> = {
  TASK: '',
  BUG: '### 环境信息\n\n\n### 缺陷描述*\n\n\n### 重现步骤\n\n\n### 实际结果\n\n\n### 期望结果*\n\n\n### 修复建议\n\n',
  REQUIREMENT: '### 用户故事/要解决的问题*\n\n\n### 意向用户*\n\n\n### 用户体验目标*\n\n\n### 链接/参考\n\n',
}
type RawProperty = { propertyID: number | string; displayName?: string; propertyName?: string; propertyType: string;
  index?: number; required?: boolean; enumeratedValues?: { id: number | string; name: string; index?: number }[]; values?: (number | string)[] }
type ChoicePage<T> = { total: number; list?: T[] | null }
const propertyTypes = new Set(['Text', 'Number', 'Select', 'MultiSelect', 'Date', 'Person', 'CheckBox', 'URL', 'Email', 'Phone'])
const optionTypes = new Set(['Select', 'MultiSelect', 'CheckBox'])
const positiveId = (value: unknown) => typeof value === 'number' || typeof value === 'string' ? issueId(String(value)) : ''
function estimateMinutes(value: unknown, required: boolean): number {
  if (value === '' && !required) return 0
  if (typeof value !== 'string' || value.length > 40 || !value.trim() || !/^(?:\d+w\s+)?(?:\d+d\s+)?(?:\d+h\s+)?(?:\d+m\s*)?\s*$/.test(`${value.trim()} `)) {
    throw new ErdaError('请填写预估时间，例如 1d 2h 30m。')
  }
  const units: Record<string, number> = { w: 2400, d: 480, h: 60, m: 1 }
  const minutes = [...value.matchAll(/(\d+)([wdhm])/g)].reduce((sum, [, amount, unit]) => sum + Number(amount) * units[unit], 0)
  if (!Number.isSafeInteger(minutes) || minutes <= 0 || minutes > 10_000_000) throw new ErdaError('请填写有效的正数预估时间。')
  return minutes
}
function timestamp(value: string): string {
  const date = new Date(value)
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
      || !Number.isFinite(+date) || date.toISOString() !== value) throw new ErdaError('请填写有效的日期。')
  return value
}

export class Erda {
  readonly projectUrl: string
  private readonly api: string
  private readonly cookies = new Map<string, string>()
  private loggingIn?: Promise<void>

  constructor(readonly config: Credentials, private readonly network: typeof fetch = fetch) {
    this.api = `${ORIGIN}/api/${config.org}`
    this.projectUrl = `${ORIGIN}/${config.org}/dop/projects/${config.project}/issues/all`
  }

  private async response(url: string, method = 'GET', payload?: object, extra: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
    const multipart = payload instanceof FormData
    const headers: Record<string, string> = { Accept: 'application/vnd.dice+json;version=1.0', Lang: 'zh-CN',
      ...(payload && !multipart ? { 'Content-Type': 'application/json' } : {}), ...extra }
    if ((url.startsWith(`${this.api}/`) || (multipart && url === `${ORIGIN}/api/files?fileFrom=issue&public=false`)) && this.cookies.size) {
      headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    }
    let resp: Response
    try {
      const timeout = AbortSignal.timeout(multipart ? 90_000 : 15_000)
      resp = await this.network(url, { method, headers, body: multipart ? payload : payload ? JSON.stringify(payload) : undefined,
        redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch { throw new ErdaError('连接 Erda 失败或超时。') }
    if (!resp.ok) {
      const message = resp.status === 401 ? 'Erda 登录已失效。' : resp.status === 403
        ? 'Erda 拒绝操作，请检查账号权限。' : `Erda 请求失败（HTTP ${resp.status}）。`
      throw new ErdaError(message, resp.status)
    }
    const lines = resp.headers.getSetCookie?.() ?? [resp.headers.get('set-cookie') ?? '']
    for (const line of lines) {
      for (const match of line.matchAll(/(?:^|,\s*)(erda_iam|OPENAPI-CSRF-TOKEN)=([^;,\r\n]*)/g)) {
        if (match[2]) this.cookies.set(match[1], match[2])
        else this.cookies.delete(match[1])
      }
    }
    return resp
  }

  private async envelope<T>(url: string, method = 'GET', payload?: object, extra: Record<string, string> = {}): Promise<Envelope<T>> {
    const resp = await this.response(url, method, payload, extra)
    const result = await resp.json().catch(() => null) as Envelope<T> | null
    if (result?.success !== true) throw new ErdaError('Erda 未接受请求，请检查账号、项目权限或状态流转。')
    return result
  }

  private async request<T>(url: string, method = 'GET', payload?: object, extra: Record<string, string> = {}): Promise<T> {
    return (await this.envelope<T>(url, method, payload, extra)).data as T
  }

  private async login(): Promise<void> {
    this.loggingIn ??= (async () => {
      this.cookies.clear()
      const authorize = new URL(`${IAM}/iam/oauth2/server/authorize`)
      authorize.search = new URLSearchParams({ client_id: 'erda', redirect_uri: 'https://openapi.erda.cloud/logincb',
        response_type: 'code', scope: 'api', state: `http://${this.config.org}-org.erda.cloud/` }).toString()
      await this.request(`${IAM}/iam/api/v1/user/login/account`, 'POST', { account: this.config.account, password: this.config.password }, {
        Origin: IAM, Referer: `${IAM}/login?${new URLSearchParams({ redirectUrl: authorize.href })}`,
        Accept: 'application/json, text/plain, */*', Pragma: 'no-cache',
      })
      if (!this.cookies.has('erda_iam')) throw new ErdaError('Erda 未建立登录会话，请检查账号配置。')
    })().finally(() => { this.loggingIn = undefined })
    return this.loggingIn
  }

  private async authenticated<T>(action: () => Promise<T>): Promise<T> {
    if (!this.cookies.has('erda_iam')) await this.login()
    const cookie = this.cookies.get('erda_iam')
    try { return await action() }
    catch (error) {
      if (!(error instanceof ErdaError) || error.status !== 401) throw error
      if (cookie === this.cookies.get('erda_iam') || !this.cookies.has('erda_iam')) await this.login()
      return action()
    }
  }

  private get<T>(path: string, query?: URLSearchParams): Promise<T> {
    return this.authenticated(() => this.request<T>(`${this.api}${path}${query ? `?${query}` : ''}`))
  }

  async projectName(): Promise<string> {
    const project = await this.get<{ id: string | number; displayName?: string; name?: string }>(`/projects/${this.config.project}`)
    if (String(project?.id) !== this.config.project) return ''
    return stringValue(project.displayName).trim() || stringValue(project.name).trim()
  }

  async uploadAttachment(name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<UploadedAttachment> {
    if (!bytes.length || bytes.length > attachmentLimit) throw new ErdaError('文件不能为空，大小须小于 20 MiB。')
    const project = await this.get<{ id: string | number }>(`/projects/${this.config.project}`)
    if (String(project?.id) !== this.config.project) throw new ErdaError('未确认当前 Erda 项目，附件未上传。')
    const token = this.cookies.get(CSRF)
    if (!token) throw new ErdaError('未取得 Erda 写入令牌，请重新打开新建表单。')
    if (signal?.aborted) throw new ErdaError('附件上传已取消。')
    const mime = rasterMime(name)
    const file = new Blob([new Uint8Array(bytes)], { type: mime || 'application/octet-stream' })
    const form = new FormData()
    form.append('file', file, encodeURIComponent(name)) // Erda's multipart handler URL-decodes the filename.
    const response = await this.response(`${ORIGIN}/api/files?fileFrom=issue&public=false`, 'POST', form,
      { [CSRF]: token, org: this.config.org, Origin: ORIGIN, Referer: this.projectUrl }, signal)
    const result = await response.json().catch(() => null) as Envelope<{ url?: string }> | null
    if (result?.success !== true) throw new ErdaError('Erda 未确认附件上传，请检查文件和账号权限。')
    const url = attachmentPath(stringValue(result.data?.url))
    if (!url) throw new ErdaError('Erda 未返回可用的附件链接。')
    return { name, url, image: !!mime }
  }

  async image(value: unknown, imageId: string): Promise<{ mime: string; bytes: Uint8Array }> {
    if (typeof imageId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(imageId)) throw new ErdaError('无效的图片编号。')
    const issue = await this.detail(value)
    const refs = issue.content.matchAll(/!\[[^\]\r\n]*\]\((?:https:\/\/erda\.cloud)?\/api\/files\/([A-Za-z0-9_-]{1,128})\)/g)
    if (![...refs].some(match => match[1] === imageId)) throw new ErdaError('该图片不属于此事项。')
    const response = await this.authenticated(() => this.response(`${this.api}/files/${imageId}`, 'GET', undefined,
      { Accept: 'image/*', Referer: this.projectUrl }))
    const mime = response.headers.get('Content-Type')?.split(';')[0] ?? ''
    const limit = 700 * 1024 // base64 must fit Orca's 1 MiB response envelope
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(mime) || !response.body) {
      await response.body?.cancel()
      throw new ErdaError('Erda 未返回支持的图片格式。')
    }
    const read = response.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      for (;;) {
        const chunk = await read.read()
        if (chunk.done) break
        length += chunk.value.byteLength
        if (length > limit) {
          await read.cancel()
          throw new ErdaError('图片较大，请在 Erda 原单查看原图。')
        }
        chunks.push(chunk.value)
      }
    } finally { read.releaseLock() }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return { mime, bytes }
  }

  async members(): Promise<Member[]> {
    type MemberPage = { total: number; list?: { userId?: string; nick?: string; name?: string }[] }
    const members = new Map<string, Member>()
    const pageSize = 100
    let read = 0
    for (let page = 1; page <= 100; page++) {
      const query = new URLSearchParams({ scopeType: 'project', scopeId: this.config.project,
        pageNo: String(page), pageSize: String(pageSize) })
      const data = await this.get<MemberPage>('/members', query)
      if (!data || !Number.isSafeInteger(Number(data.total)) || Number(data.total) < 0) {
        throw new ErdaError('Erda 未返回有效的项目成员列表。')
      }
      const rows = data.list ?? []
      for (const row of rows) {
        const id = stringValue(row.userId).trim()
        if (id) members.set(id, { id, name: stringValue(row.nick).trim() || stringValue(row.name).trim() || id })
      }
      read += rows.length
      if (read >= Number(data.total)) return [...members.values()]
      if (!rows.length) break
    }
    throw new ErdaError('项目成员列表未能完整读取，请重试。')
  }

  private async createOptions<T>(path: string, params: Record<string, string>, pageSize: number): Promise<T[]> {
    const rows: T[] = []
    for (let pageNo = 1; pageNo <= 50; pageNo++) {
      const data = await this.get<ChoicePage<T>>(path, new URLSearchParams({ ...params, pageNo: String(pageNo), pageSize: String(pageSize) }))
      if (!data || !Number.isSafeInteger(Number(data.total)) || Number(data.total) < 0) break
      const list = data.list ?? []
      if (!Array.isArray(list)) break
      rows.push(...list)
      if (rows.length >= Number(data.total)) return rows
      if (!list.length) break
    }
    throw new ErdaError('Erda 未返回完整的新建表单选项。')
  }

  private async createContext(type: CreateType): Promise<{ orgID: number; form: CreateForm }> {
    if (type !== 'BUG' && type !== 'TASK' && type !== 'REQUIREMENT') throw new ErdaError('请选择可新建的事项类型。')
    const projectID = this.config.project
    const [project, me, members, iterations, labels] = await Promise.all([
      this.get<{ id: number | string; orgId: number | string }>(`/projects/${projectID}`),
      this.get<{ id: string; name?: string; nick?: string }>('/users/me'),
      this.members(),
      this.createOptions<{ id: number | string; title: string }>('/iterations', { projectID, withoutIssueSummary: 'true' }, 100),
      this.createOptions<{ name: string }>('/labels', { projectID, type: 'issue' }, 300),
    ])
    if (String(project?.id) !== projectID || !Number.isSafeInteger(Number(project.orgId)) || Number(project.orgId) < 1 || !me?.id) {
      throw new ErdaError('无法读取 Erda 项目或当前账号，不能创建事项。')
    }
    const orgID = Number(project.orgId)
    const scope = { orgID: String(orgID), scopeType: 'project', scopeID: projectID }
    const [properties, stages] = await Promise.all([
      this.get<RawProperty[] | null>('/issues/actions/get-properties', new URLSearchParams({ ...scope, propertyIssueType: type })),
      type === 'REQUIREMENT' ? [] : this.get<{ name: string; value: string }[] | null>('/issues/action/get-stage',
        new URLSearchParams({ ...scope, issueType: type, onlyCurrentScopeType: 'true' })),
    ])
    const assignee = String(me.id)
    if (!members.some(member => member.id === assignee)) members.unshift({ id: assignee, name: me.nick || me.name || assignee })
    if (!Array.isArray(properties ?? []) || !Array.isArray(stages ?? [])) throw new ErdaError('Erda 未返回有效的表单定义。')
    const fields: CreateField[] = []
    for (const row of [...(properties ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
      const id = positiveId(row.propertyID)
      const name = row.displayName || row.propertyName
      if (!id || !name || !propertyTypes.has(row.propertyType)) {
        if (row.required) throw new ErdaError('此项目配置了暂不支持的必填字段，请在 Erda 网页创建。')
        continue
      }
      const options = [...(row.enumeratedValues ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        .map(value => ({ id: positiveId(value.id), name: value.name })).filter(value => value.id && value.name)
      let defaults = (row.values ?? []).map(String).filter(value => options.some(option => option.id === value))
      if (row.required && !defaults.length && ['Select', 'MultiSelect'].includes(row.propertyType) && options.length) defaults = [options[0].id]
      if (row.propertyType === 'Select') defaults = defaults.slice(0, 1)
      fields.push({ id, name, type: row.propertyType, required: row.required === true, options, defaults })
    }
    const stageOptions = (stages ?? []).filter(row => typeof row.value === 'string' && row.value && row.name)
      .map(row => ({ id: row.value, name: row.name }))
    if (type !== 'REQUIREMENT' && !stageOptions.length) throw new ErdaError('Erda 没有配置此类型的必填选项，请在 Erda 检查项目设置。')
    return { orgID, form: { type, assignee, members, fields, stages: stageOptions, content: descriptionTemplates[type],
      labels: [...new Set(labels.map(row => row.name).filter(Boolean))],
      iterations: iterations.map(row => ({ id: positiveId(row.id), name: row.title })).filter(row => row.id && row.name) } }
  }

  async createForm(type: CreateType): Promise<CreateForm> { return (await this.createContext(type)).form }

  private async submitIssue(path: string, payload: object): Promise<unknown> {
    const token = this.cookies.get(CSRF)
    if (!token) throw new ErdaError('未取得 Erda 写入令牌，请重新打开新建表单。')
    const resp = await this.response(`${this.api}${path}`, 'POST', payload, { [CSRF]: token, Origin: ORIGIN, Referer: this.projectUrl })
    const result = await resp.json().catch(() => null) as Envelope<unknown> | null
    if (result?.success === false) throw new ErdaError('Erda 拒绝新建或保存，请检查输入及账号权限。', 422)
    if (result?.success !== true) throw new ErdaError('未确认 Erda 的写入结果。')
    return result.data
  }

  async create(input: CreateInput, signal?: AbortSignal): Promise<CreateResult> {
    if (!input || input.confirmed !== true) throw new ErdaError('请从新建表单确认提交。')
    const { type, assignee, stage, priority, complexity, severity, startDate, endDate, iteration } = input
    const title = stringValue(input.title).trim(), content = input.content
    if (!title || title.length > 255 || typeof content !== 'string' || content.length > 100_000) throw new ErdaError('请填写不超过 255 字的标题及有效的描述。')
    if (!['URGENT', 'HIGH', 'NORMAL', 'LOW'].includes(priority) || !['HARD', 'NORMAL', 'EASY'].includes(complexity)
      || (type === 'BUG' && !['FATAL', 'SERIOUS', 'NORMAL', 'SLIGHT', 'SUGGEST'].includes(severity))) throw new ErdaError('优先级、复杂度或严重程度无效。')
    const minutes = estimateMinutes(input.estimate, type !== 'REQUIREMENT')
    const planStartedAt = startDate ? timestamp(startDate) : undefined
    const planFinishedAt = endDate ? timestamp(endDate) : undefined
    if (planStartedAt && planFinishedAt && planStartedAt > planFinishedAt) throw new ErdaError('截止日期不能早于开始时间。')
    const { orgID, form } = await this.createContext(type)
    const isMember = (id: string) => form.members.some(member => member.id === id)
    if (!isMember(assignee)) throw new ErdaError('请选择项目处理人。')
    if (type !== 'REQUIREMENT' && !form.stages.some(choice => choice.id === stage)) throw new ErdaError(`请选择${type === 'TASK' ? '任务类型' : '引入源'}。`)
    if (iteration !== '' && !form.iterations.some(choice => choice.id === iteration)) throw new ErdaError('请选择有效的所属迭代。')
    if (!Array.isArray(input.labels) || input.labels.length > 50 || input.labels.some(label => !form.labels.includes(label))) throw new ErdaError('请选择现有的项目标签。')
    if (!input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields) || Object.keys(input.fields).some(id => !form.fields.some(field => field.id === id))) {
      throw new ErdaError('自定义字段已变更，请重新打开表单。')
    }
    const property = []
    for (const field of form.fields) {
      const fieldValues = Object.hasOwn(input.fields, field.id) ? input.fields[field.id] : []
      if (!Array.isArray(fieldValues) || fieldValues.length > 200 || fieldValues.some(value => typeof value !== 'string' || value.length > 10_000)) {
        throw new ErdaError(`「${field.name}」的值无效。`)
      }
      const values = [...new Set(fieldValues.map(value => value.trim()).filter(Boolean))]
      if (!values.length) {
        if (field.required) throw new ErdaError(`请填写「${field.name}」。`)
        continue
      }
      const definition = { propertyID: Number(field.id), propertyType: field.type, required: field.required }
      const [value] = values
      if (optionTypes.has(field.type)) {
        if ((field.type === 'Select' && values.length > 1) || values.some(v => !field.options.some(option => option.id === v))) {
          throw new ErdaError(`请选择有效的「${field.name}」。`)
        }
        property.push({ ...definition, values: values.map(Number) })
      } else {
        if (values.length !== 1 || (field.type === 'Person' && !isMember(value)) || (field.type === 'Number' && !Number.isFinite(Number(value)))
          || (field.type === 'URL' && !/^https?:\/\/[^\s/]+/i.test(value)) || (field.type === 'Email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) {
          throw new ErdaError(`请填写有效的「${field.name}」。`)
        }
        property.push({ ...definition, arbitraryValue: field.type === 'Date' ? timestamp(value) : value })
      }
    }
    const projectID = Number(this.config.project)
    const payload = { type, title, content, assignee, projectID, iterationID: iteration ? Number(iteration) : -1, priority, complexity,
      planStartedAt, planFinishedAt, labels: [...new Set(input.labels)],
      ...(minutes && { issueManHour: { estimateTime: minutes, remainingTime: minutes } }),
      ...(type === 'TASK' && { taskType: stage }), ...(type === 'BUG' && { bugStage: stage, severity, owner: assignee }) }
    if (signal?.aborted) throw new ErdaError('创建请求已取消。')
    if (!this.cookies.has(CSRF)) throw new ErdaError('未取得 Erda 写入令牌，请重新打开新建表单。')
    let id: string
    try {
      const response = await this.submitIssue('/issues', payload)
      id = positiveId(response)
      if (!id) throw new ErdaError('Erda 未返回事项编号。')
    } catch (error) {
      // A timeout or unreadable response may still have created the issue. Never retry POST automatically.
      if (error instanceof ErdaError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) throw error
      return { status: 'unknown', url: `${this.projectUrl}?tab=${type}` }
    }
    const url = `${this.projectUrl}?${new URLSearchParams({ tab: type, id, type })}`
    if (property.length) {
      try { await this.submitIssue('/issues/actions/create-property-instance', { orgID, projectID, issueID: Number(id), property }) }
      catch { return { status: 'created', id, url, warning: '事项已创建，但自定义字段未确认保存。请打开原单检查，不要重复新建。' } }
    }
    return { status: 'created', id, url }
  }

  private async workflow(type: IssueType | 'ALL'): Promise<State[]> {
    const query = new URLSearchParams({ projectID: this.config.project })
    if (type !== 'ALL') query.set('issueType', type)
    const states = await this.get<RawState[]>('/issues/actions/get-state-relations', query)
    if (!Array.isArray(states)) throw new ErdaError('Erda 未返回该项目的事项状态。')
    return states.map(stateOf)
  }

  private belongs(issue: RawIssue): issue is RawIssue & { type: IssueType } {
    return issueTypes.has(issue?.type) && String(issue.projectID) === this.config.project
  }

  async list(page: number, filter: string, search: string, tab: IssueTab = 'BUG', assignee = ''): Promise<Queue> {
    if (!Number.isSafeInteger(page) || page < 1 || page > 10_000 || typeof search !== 'string' || search.length > 150
        || !issueTabs.has(tab) || typeof assignee !== 'string' || (assignee !== '' && !/^[A-Za-z0-9_.:@-]{1,128}$/.test(assignee))) {
      throw new ErdaError('搜索条件无效。')
    }
    const states = await this.workflow(tab)
    const selected = filter === 'active' ? states.filter(s => !['DONE', 'CLOSED'].includes(s.kind)) : states.filter(s => s.id === filter)
    if (filter !== 'all' && !selected.length) {
      if (filter === 'active') return { issues: [], total: 0, page, pageSize: PAGE_SIZE, states }
      throw new ErdaError('该状态已变更，请重新选择。')
    }
    const query = new URLSearchParams({ projectID: this.config.project, pageNo: String(page), pageSize: String(PAGE_SIZE) })
    if (tab !== 'ALL') query.set('type', tab)
    if (assignee) query.set('assignee', assignee)
    for (const state of selected) query.append('state', state.id)
    if (search.trim()) query.set(/^#?[0-9]+$/.test(search.trim()) ? 'IDs' : 'title', search.trim().replace(/^#(?=[0-9]+$)/, ''))
    const data = await this.get<{ list?: RawIssue[]; total: number }>('/issues', query)
    if (!data || !Number.isSafeInteger(Number(data.total))) throw new ErdaError('Erda 未返回有效的事项列表。')
    const issues = (data.list ?? []).filter((row): row is RawIssue & { type: IssueType } =>
      this.belongs(row) && (tab === 'ALL' || row.type === tab)).map(row => this.summary(row, states))
    return { issues, total: Number(data.total), page, pageSize: PAGE_SIZE, states }
  }

  private summary(issue: RawIssue & { type: IssueType }, states: State[]) {
    const id = String(issue.state)
    return { id: issueId(String(issue.id)), type: issue.type, title: issue.title, priority: stringValue(issue.priority),
      updatedAt: stringValue(issue.updatedAt),
      state: states.find(s => s.id === id) ?? { id, name: `状态 ${id}`, kind: '' } }
  }

  async detail(value: unknown): Promise<Detail> {
    const id = issueId(value)
    const { data: row, userInfo } = await this.authenticated(() => this.envelope<RawIssue>(`${this.api}/issues/${id}`))
    if (!row || !this.belongs(row) || String(row.id) !== id) throw new ErdaError('找不到当前项目的这个事项。')
    const person = (value: unknown) => {
      const userId = stringValue(value).trim()
      if (!userId || userId === '0') return ''
      const user = userInfo && Object.hasOwn(userInfo, userId) ? userInfo[userId] : undefined
      return stringValue(user?.nick).trim() || stringValue(user?.name).trim() || userId
    }
    const buttons = row.issueButton ?? []
    const states = buttons.some(b => String(b.stateID) === String(row.state)) ? buttons.map(stateOf) : await this.workflow(row.type)
    const summary = this.summary(row, states)
    const allowed = (kind: 'WORKING' | 'RESOLVED' | 'DONE') => {
      if ([kind, 'RESOLVED', 'DONE', 'CLOSED', ''].includes(summary.state.kind)) return null
      const matches = buttons.filter(b => b.permission === true && b.stateBelong === kind && String(b.stateID) !== summary.state.id)
      // Requirements group both「进行中」and「测试中」under WORKING; do not pick testing implicitly.
      const working = buttons.filter(b => b.stateBelong === 'WORKING')
      const choices = kind === 'WORKING' && working.length > 1 ? matches.filter(b => b.stateName === '进行中') : matches
      return choices.length === 1 ? stateOf(choices[0]) : null
    }
    return { ...summary, content: stringValue(row.content), severity: stringValue(row.severity),
      assignee: person(row.assignee), creator: person(row.creator), createdAt: stringValue(row.createdAt),
      planStartedAt: stringValue(row.planStartedAt), planFinishedAt: stringValue(row.planFinishedAt),
      startTime: stringValue(row.startTime), finishTime: stringValue(row.finishTime),
      labels: Array.isArray(row.labelDetails) ? row.labelDetails.map(label => stringValue(label?.name)).filter(Boolean) : [],
      target: allowed(['BUG', 'TICKET'].includes(row.type) ? 'RESOLVED' : 'DONE'), workingTarget: allowed('WORKING'),
      url: `${this.projectUrl}?${new URLSearchParams({ tab: issueTabs.has(row.type) ? row.type : 'ALL', id, type: row.type })}` }
  }

  async resolve(input: Approval, signal?: AbortSignal): Promise<Detail> {
    if (input.confirmed !== true) throw new ErdaError('请勾选回写确认。')
    if (input.evidence !== undefined && (typeof input.evidence !== 'string' || input.evidence.length > 3000)) {
      throw new ErdaError('验证结果须为不超过 3000 字符的文本。')
    }
    return this.transition(input, 'target', '完成状态', signal)
  }

  start(input: Transition, signal?: AbortSignal): Promise<Detail> {
    return this.transition(input, 'workingTarget', '进行中', signal)
  }

  private async transition(input: Transition, field: 'workingTarget' | 'target', label: string, signal?: AbortSignal): Promise<Detail> {
    const issue = await this.detail(input.id)
    if (!issue.updatedAt || issue.updatedAt !== input.updatedAt || issue.state.id !== input.state) {
      throw new ErdaError('Erda 上的记录已更新，请重新打开缺陷再核对。')
    }
    const target = issue[field]
    if (!target || target.id !== input.target) throw new ErdaError(`当前状态或账号不能标记为${label}。`)
    const token = this.cookies.get(CSRF)
    if (!token) throw new ErdaError('未取得 Erda 写入令牌，请刷新后重试。')
    if (signal?.aborted) throw new ErdaError('回写请求已取消。')
    try {
      await this.request(`${this.api}/issues/${issue.id}`, 'PUT', { id: Number(issue.id), state: Number(target.id) },
        { [CSRF]: token, Origin: ORIGIN, Referer: this.projectUrl })
      const result = await this.detail(issue.id)
      if (result.state.id === target.id) return result
    } catch (error) {
      const message = error instanceof ErdaError ? error.message : 'Erda 响应异常。'
      throw new ErdaError(`${message} 尚未确认回写结果，请先刷新详情。`)
    }
    throw new ErdaError(`回读未确认「${label}」，请先刷新详情。`)
  }
}
