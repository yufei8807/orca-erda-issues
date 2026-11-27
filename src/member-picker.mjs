let nextPicker = 0
const normalize = text => text.normalize('NFKC').toLocaleLowerCase('zh-CN').trim()

export function createMemberPicker(root, { label, name, members = [], value = '', empty = '不指定', required = false, disabled = false }) {
  const id = `member-picker-${++nextPicker}`
  const caption = document.createElement('label')
  caption.htmlFor = id
  caption.textContent = required ? `${label} *` : label
  const input = document.createElement('input')
  Object.assign(input, { id, type: 'text', autocomplete: 'off', spellcheck: false, placeholder: '搜索姓名或 ID', required, disabled })
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-autocomplete', 'list')
  const list = document.createElement('ul')
  list.id = `${id}-options`
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', label)
  input.setAttribute('aria-controls', list.id)
  const popup = document.createElement('div')
  popup.className = 'member-options'
  const status = document.createElement('div')
  status.className = 'member-empty muted'
  status.setAttribute('role', 'status')
  popup.append(list, status)
  const field = document.createElement('div')
  field.className = 'member-field'
  const committed = document.createElement('input')
  committed.type = 'hidden'
  committed.name = name
  field.append(input, popup, committed)
  root.classList.add('member-picker')
  root.replaceChildren(caption, field)

  let choices, results = [], highlighted = -1
  const selected = () => choices.find(choice => choice.id === committed.value)?.label ?? (committed.value ? `成员 ${committed.value}` : '')

  function setHighlighted(index, scroll = false) {
    highlighted = index
    for (const [index, item] of [...list.children].entries()) item.classList.toggle('is-highlighted', index === highlighted)
    const item = list.children[index]
    if (item) {
      input.setAttribute('aria-activedescendant', item.id)
      if (scroll) item.scrollIntoView?.({ block: 'nearest' })
    } else input.removeAttribute('aria-activedescendant')
  }
  function close() {
    popup.hidden = true
    input.setAttribute('aria-expanded', 'false')
    setHighlighted(-1)
  }
  function validate() {
    const valid = input.value === selected()
    input.setCustomValidity(valid ? '' : '请从搜索结果中选择成员，或按 Esc 恢复原选择。')
    if (valid) input.removeAttribute('aria-invalid')
    else input.setAttribute('aria-invalid', 'true')
  }
  function sync() {
    input.value = selected()
    validate()
  }
  function select(member) {
    const changed = committed.value !== member.id
    committed.value = member.id
    sync()
    close()
    if (changed) root.dispatchEvent(new Event('member-change', { bubbles: true }))
  }
  function open(query = '') {
    if (input.disabled) return
    const term = normalize(query)
    const matches = choices.filter(choice => !term || normalize(choice.name).includes(term) || normalize(choice.id).includes(term))
    results = !required && !term ? [{ id: '', label: empty }, ...matches] : matches
    list.replaceChildren(...results.map((member, index) => {
      const item = document.createElement('li')
      item.id = `${id}-option-${index}`
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(member.id === committed.value))
      item.textContent = member.label
      item.addEventListener('pointerdown', event => event.preventDefault())
      item.addEventListener('click', () => { if (!input.disabled) select(member) })
      return item
    }))
    list.hidden = !results.length
    status.hidden = !!results.length
    status.textContent = results.length ? '' : '没有匹配的成员'
    popup.hidden = false
    input.setAttribute('aria-expanded', 'true')
    list.scrollTop = 0
    setHighlighted(-1)
  }
  function setMembers(next) {
    const counts = new Map()
    for (const member of next) counts.set(member.name, (counts.get(member.name) ?? 0) + 1)
    choices = [...next].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map(member =>
      ({ ...member, label: counts.get(member.name) > 1 ? `${member.name}（${member.id}）` : member.name }))
    sync()
    close()
  }

  input.addEventListener('focus', () => { open(input.value === selected() ? '' : input.value); input.select() })
  input.addEventListener('click', () => { if (popup.hidden) open(input.value === selected() ? '' : input.value) })
  input.addEventListener('input', event => { if (!event.isComposing) { validate(); open(input.value) } })
  input.addEventListener('compositionend', () => { validate(); open(input.value) })
  input.addEventListener('blur', () => { close(); validate() })
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      sync()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (popup.hidden) open(input.value === selected() ? '' : input.value)
      if (results.length) setHighlighted(event.key === 'ArrowDown' ? (highlighted + 1) % results.length
        : (highlighted < 0 ? results.length - 1 : (highlighted - 1 + results.length) % results.length), true)
    } else if (event.key === 'Enter' && !popup.hidden) {
      event.preventDefault()
      if (highlighted >= 0 || results.length === 1) select(results[Math.max(0, highlighted)])
    }
  })
  committed.value = value
  setMembers(members)
  return { input, setMembers, get value() { return committed.value }, set value(next) { committed.value = next; sync(); close() },
    set disabled(next) { input.disabled = next; if (next) close() } }
}
