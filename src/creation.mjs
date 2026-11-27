import { createMemberPicker } from './member-picker.mjs'

const issueNames = { REQUIREMENT: '需求', TASK: '任务', BUG: '缺陷' }
const idOptions = values => values.map(([id, name]) => ({ id, name }))
const priorities = idOptions([['URGENT', '紧急'], ['HIGH', '高'], ['NORMAL', '中'], ['LOW', '低']])
const complexities = idOptions([['HARD', '复杂'], ['NORMAL', '中'], ['EASY', '简单']])
const severities = idOptions([['FATAL', 'P0 致命'], ['SERIOUS', 'P1 严重'], ['NORMAL', 'P2 一般'], ['SLIGHT', 'P3 轻微'], ['SUGGEST', 'P4 建议']])
const make = (tag, props = {}) => Object.assign(document.createElement(tag), props)

function field(parent, title, control, required = false) {
  const label = make('label')
  label.append(make('span', { textContent: required ? `${title} *` : title }), control)
  control.required = required
  parent.append(label)
  return control
}

function select(name, options, value = '', placeholder) {
  const node = make('select', { name })
  if (placeholder) node.append(new Option(placeholder, ''))
  for (const { id, name: label } of options) node.append(new Option(label, id))
  node.value = value
  return node
}

function checklist(parent, name, title, options, selected = [], required = false) {
  const group = make('fieldset')
  group.append(make('legend', { textContent: required ? `${title} *` : title }))
  for (const choice of options) {
    const label = make('label')
    label.append(make('input', { name, type: 'checkbox', value: choice.id, checked: selected.includes(choice.id) }), choice.name)
    group.append(label)
  }
  parent.append(group)
}

export function renderCreateFields(root, form) {
  const { type, content, assignee, members, stages, iterations, labels, fields } = form
  root.replaceChildren()
  field(root, '标题', make('input', { name: 'title', maxLength: 255, placeholder: `输入${issueNames[type]}名称` }), true)
  const basics = make('div', { className: 'creation-grid' })
  const assigneeField = make('div')
  basics.append(assigneeField)
  createMemberPicker(assigneeField, { label: '处理人', name: 'assignee', members, value: assignee, required: true })
  field(basics, '所属迭代', select('iteration', iterations, '', '未指定'))
  field(basics, '开始时间', make('input', { type: 'date', name: 'startDate' }))
  field(basics, '截止日期', make('input', { type: 'date', name: 'endDate' }))
  field(basics, '优先级', select('priority', priorities, 'NORMAL'), true)
  field(basics, '复杂度', select('complexity', complexities, 'NORMAL'), true)
  if (type === 'BUG') field(basics, '严重程度', select('severity', severities, 'NORMAL'), true)
  field(basics, '预估时间', make('input', { name: 'estimate', maxLength: 40, placeholder: '例如 1d 2h' }), type !== 'REQUIREMENT')
  if (type !== 'REQUIREMENT') field(basics, type === 'TASK' ? '任务类型' : '引入源', select('stage', stages, stages[0]?.id ?? '', '请选择'), true)
  root.append(basics)
  const description = field(root, '描述（Markdown）', make('textarea', { id: 'create-description', name: 'content', value: content, rows: 8, maxLength: 100_000 }))
  const attachments = make('div', { className: 'attachment-toolbar' })
  const attach = make('button', { id: 'add-attachments', className: 'workflow-action', type: 'button', textContent: '添加附件' })
  const picker = make('input', { id: 'attachment-files', type: 'file', multiple: true, hidden: true })
  const status = make('span', { id: 'attachment-status', className: 'muted', textContent: '选择后上传到 Erda，单个文件小于 20 MiB' })
  status.setAttribute('role', 'status')
  attach.setAttribute('aria-describedby', status.id)
  attach.onclick = () => picker.click()
  attachments.append(attach, picker, status)
  description.parentElement.after(attachments)
  if (labels.length) checklist(root, 'labels', '标签', labels.map(name => ({ id: name, name })))
  const extra = make('div', { className: 'creation-grid' })
  for (const definition of fields) {
    const name = `custom-${definition.id}`
    const title = definition.name, required = definition.required, initial = definition.defaults[0] ?? ''
    if (definition.type === 'MultiSelect' || definition.type === 'CheckBox') {
      checklist(root, name, title, definition.options, definition.defaults, required)
    } else if (definition.type === 'Person') {
      const personField = make('div')
      extra.append(personField)
      createMemberPicker(personField, { label: title, name, members, value: initial, required })
    } else if (definition.type === 'Select') {
      field(extra, title, select(name, definition.options, initial, '请选择'), required)
    } else {
      const inputType = { Date: 'date', URL: 'url', Number: 'number', Email: 'email', Phone: 'tel' }[definition.type] ?? 'text'
      const control = make('input', { name, type: inputType, maxLength: 10000 })
      if (inputType === 'number') control.step = 'any'
      field(extra, title, control, required)
    }
  }
  if (extra.childElementCount) root.append(extra)
}

function localDate(value, end = false) {
  return value ? new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}`).toISOString() : ''
}

export function readCreateInput(node, form) {
  const data = new FormData(node)
  const value = name => String(data.get(name) ?? '')
  const fields = Object.fromEntries(form.fields.map(definition => {
    const values = data.getAll(`custom-${definition.id}`).filter(Boolean).map(String)
    if (definition.required && !values.some(item => item.trim())) throw new Error(`请填写「${definition.name}」。`)
    return [definition.id, definition.type === 'Date' ? values.map(item => localDate(item)) : values]
  }))
  return { type: form.type, title: value('title'), content: value('content'), assignee: value('assignee'),
    stage: value('stage'), estimate: value('estimate'), priority: value('priority'), complexity: value('complexity'), severity: value('severity'),
    iteration: value('iteration'), startDate: localDate(value('startDate')), endDate: localDate(value('endDate'), true),
    labels: data.getAll('labels').map(String), fields, confirmed: true }
}
