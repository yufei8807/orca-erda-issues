import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const blankComposerLabels = ['随心输入，@ 引用文件，/ 使用命令', 'Ask anything, @ to mention files, / for commands']

export function emptyComposer(snapshot) {
  const id = snapshot?.focusedElementId
  const windowId = snapshot?.window?.id
  if (!windowId || typeof snapshot.treeText !== 'string') return null
  const rows = snapshot.treeText.split('\n')
  // A newly launched chat can be active before its composer has keyboard focus.
  const newChat = rows.some(line => /^\s*\d+ container, Text: (?:开始与 .+ 聊天|Start (?:a )?chat(?:ting)? with )/.test(line))
  const composers = rows.flatMap(line => {
    const match = /^\s*(\d+) text entry area \(settable\) (.+)$/.exec(line)
    return match && blankComposerLabels.includes(match[2]) ? [Number(match[1])] : []
  })
  if (composers.length !== 1 || (!newChat && composers[0] !== id)) return null
  return { id: composers[0], windowId }
}

function localClient(executable) {
  const path = resolve(executable, '../../app.asar.unpacked/out/cli/runtime/client.js')
  if (!existsSync(path)) return null
  try {
    const { RuntimeClient } = require(path)
    return new RuntimeClient(undefined, 2500, null, null, executable)
  } catch { return null }
}

async function isActive(client, { worktreeId, sessionId }) {
  const reply = await client.call('session.tabs.list', { worktree: worktreeId })
  const snapshot = reply.result?.snapshot ?? reply.result
  // Orca may adopt a different desktop tab ID; the session ID remains authoritative.
  return snapshot?.tabs?.some(tab => tab.type === 'agent-session' && tab.sessionId === sessionId
    && tab.id === snapshot.activeTabId && tab.isActive === true) === true
}

function computer(executable, args, text) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['computer', ...args, '--app', 'com.stablyai.orca', '--environment', 'local',
      ...(args[0] === 'list-windows' ? [] : ['--no-screenshot']), '--json'],
      { stdio: ['pipe', 'pipe', 'ignore'], timeout: 10_000 })
    const output = []
    let size = 0
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 1024 * 1024) child.kill()
      else output.push(chunk)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(text)
    child.on('error', reject)
    child.on('close', () => {
      try { resolve(JSON.parse(Buffer.concat(output).toString('utf8'))) }
      catch { resolve(null) }
    })
  })
}

export async function fillAgentDraft(executable, target, prompt, signal) {
  const client = localClient(executable)
  if (!client || !target.worktreeId || !target.sessionId) return false
  const session = `erda-draft-${target.sessionId}`
  const until = Date.now() + 4500
  try {
    const windows = await computer(executable, ['list-windows'])
    // Avoid guessing which window displayed the new session when several are open.
    if (!windows?.ok || windows.result?.windows?.length !== 1) return false
    const [window] = windows.result.windows
    if (!window.id || window.isMinimized) return false
    do {
      if (signal?.aborted) return false
      if (await isActive(client, target)) {
        const state = await computer(executable, ['get-app-state', '--window-id', String(window.id), '--session', session, '--max-elements', '180'])
        const composer = emptyComposer(state?.result?.snapshot)
        if (state?.ok && composer && String(composer.windowId) === String(window.id) && !signal?.aborted && await isActive(client, target)) {
          if (signal?.aborted) return false
          // Accessibility value assignment does not send keys or click Send. Never retry a possibly applied write.
          const result = await computer(executable, ['set-value', '--session', session, '--window-id', String(composer.windowId),
            '--element-index', String(composer.id), '--value-stdin'], prompt)
          return result?.ok === true && result.result?.action?.verification?.state === 'verified'
        }
      }
      if (Date.now() < until) await delay(150, undefined, { signal })
    } while (Date.now() < until)
  } catch { /* Unsupported host or missing Desktop accessibility: return the editable draft to the panel. */ }
  return false
}
