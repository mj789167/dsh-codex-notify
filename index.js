import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, 'toast.ps1')
const APP_ID = 'electron.app.DeepSeek Harness'
const APP_NAME = 'DeepSeek Harness'
const POWERSHELL = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
const MAX_TITLE = 160
const MAX_BODY = 1200
const PRESENCE_TTL_MS = 45_000

function json(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function isLoopback(req) {
  const host = String(req.headers?.host ?? '').toLowerCase()
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
}

function trusted(ctx, req) {
  try {
    const connection = ctx.get('connection') || ctx.connection
    if (connection && typeof connection.requestRejection === 'function') {
      return !connection.requestRejection(req)
    }
  } catch { /* fall through */ }
  return isLoopback(req)
}

function clean(value, max) {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return text.slice(0, max)
}

function sessionLabel(session) {
  try {
    const cwd = session?.header?.cwd
    if (typeof cwd === 'string' && cwd.length > 0) {
      const base = path.basename(cwd)
      if (base.length > 0) return base
    }
  } catch { /* use the app name */ }
  return APP_NAME
}

function turnNotification(event) {
  const kind = event?.data?.reason?.kind
  if (kind === 'completed') return '任务已完成'
  if (kind === 'error') return '任务结束，出现错误'
  if (kind === 'max-tokens') return '任务已结束：达到输出上限'
  return undefined
}

function showToast(title, body) {
  if (!fs.existsSync(SCRIPT)) {
    return Promise.resolve({ ok: false, error: 'toast.ps1 is missing' })
  }
  return new Promise((resolve) => {
    execFile(POWERSHELL, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden',
      '-File', SCRIPT,
      '-Title', title,
      '-Body', body,
      '-AppId', APP_ID,
    ], {
      windowsHide: true,
      timeout: 25000,
      maxBuffer: 64 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        resolve({ ok: false, error: String(stderr || error.message || error).slice(0, 800) })
        return
      }
      resolve({ ok: true, channel: clean(stdout, 80) || 'windows-toast' })
    })
  })
}

function announce(title, body) {
  void showToast(title, body).then((result) => {
    if (!result.ok) console.warn(`[dsh-notify] ${result.error}`)
  })
}

// Register the AppUserModelId and initialize the toast notifier at Host startup
// (without showing a banner), so the first real notification after a restart is
// not the one Windows swallows while the notification platform warms up.
function primeToast() {
  try {
    if (!fs.existsSync(SCRIPT)) return
    const child = execFile(POWERSHELL, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden',
      '-File', SCRIPT,
      '-Title', 'DeepSeek Harness',
      '-Body', '通知已就绪',
      '-AppId', APP_ID,
      '-Test',
    ], { windowsHide: true, timeout: 15000 }, () => {})
    child.on('error', () => {})
  } catch { /* priming is best effort */ }
}

export const name = 'dsh-codex-notify'
export const inject = ['webServer', 'connection', 'sessionTitle']

export function apply(ctx) {
  primeToast()
  const presence = {
    at: 0,
    visible: false,
    focused: false,
    sessionId: '',
    notifyWhenFocused: true,
  }

  function viewing(sessionId) {
    if (Date.now() - presence.at > PRESENCE_TTL_MS) return false
    return presence.visible
      && presence.focused
      && presence.sessionId !== ''
      && presence.sessionId === String(sessionId)
  }

  function suppressed(sessionId) {
    return presence.notifyWhenFocused === false && viewing(sessionId)
  }

  // Toast title: the session's own title when one has been generated, else the
  // working-directory name.
  function labelOf(session) {
    try {
      const snapshot = ctx.sessionTitle?.get?.(session)
      const title = snapshot && typeof snapshot.title === 'string' ? snapshot.title.trim() : ''
      if (title) return clean(title, 100)
    } catch { /* fall back to the working-directory name */ }
    return sessionLabel(session)
  }

  // Latest assistant answer text per session, accumulated from the live
  // assistant stream so the completion toast can show the actual reply.
  const replyText = new Map()
  function oneLine(text, max) {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
    return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat
  }

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    try {
      if (!frame) return
      const id = String(agent?.session?.id ?? agent?.id ?? '')
      if (!id) return
      if (frame.type === 'start') { replyText.set(id, ''); return }
      if (frame.type === 'end') return
      if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta') {
        const next = (replyText.get(id) || '') + (frame.chunk.text || '')
        replyText.set(id, next.length > 4000 ? next.slice(-4000) : next)
      }
    } catch { /* never interfere with streaming */ }
  }, { global: true })

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    if (session?.header?.origin === 'subagent') return
    const base = turnNotification(event)
    if (!base) return
    const id = String(session?.id ?? session?.header?.id ?? '')
    if (!id || suppressed(id)) return
    const answer = oneLine(replyText.get(id), 280)
    replyText.delete(id)
    announce(labelOf(session), answer || base)
  }, { global: true })

  ctx.on('approval/request', (request, next) => {
    try {
      const session = request?.agent?.session
      const id = String(session?.id ?? request?.agent?.id ?? '')
      if (session?.header?.origin !== 'subagent' && id && !suppressed(id)) {
        const tool = clean(request?.toolName, 80)
        announce(
          session ? labelOf(session) : APP_NAME,
          tool ? `等待你确认：${tool}` : '有操作等待你确认',
        )
      }
    } catch { /* never interfere with the approval waterfall */ }
    return typeof next === 'function' ? next() : undefined
  }, { global: true, prepend: true })

  // Ask-user-question prompts (the model asking you to choose or answer) also
  // deserve a notification. Same waterfall shape as approvals: announce, then
  // delegate so the real UI answerer still receives the request.
  ctx.on('user-questions/request', (request, next) => {
    try {
      const session = request?.agent?.session
      const id = String(session?.id ?? request?.agent?.id ?? '')
      const questions = Array.isArray(request?.questions) ? request.questions : []
      // Security-sensitive approvals (e.g. CUA "allow control of keyboard/mouse")
      // arrive as user-questions with intent.kind==='approval'. Always notify for
      // those, even when the foreground-notification switch would suppress it.
      const isApproval = questions.some((q) => q && (q.id === 'cua-system-input' || q?.intent?.kind === 'approval'))
      if (session?.header?.origin !== 'subagent' && (isApproval || !id || !suppressed(id))) {
        const label = clean(questions[0]?.header || questions[0]?.question, 120)
        const verb = isApproval ? '等待你确认' : '等待你回答'
        const body = label
          ? (questions.length > 1 ? `${verb}（共 ${questions.length} 个问题）：${label}` : `${verb}：${label}`)
          : (isApproval ? '有操作等待你确认' : '有提问等待你回答')
        announce(session ? labelOf(session) : APP_NAME, body)
      }
    } catch { /* never interfere with the question waterfall */ }
    return typeof next === 'function' ? next() : undefined
  }, { global: true, prepend: true })

  if (!ctx.webServer || typeof ctx.webServer.register !== 'function') return

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/api/toast',
    handler: async (req, res) => {
      if (!trusted(ctx, req)) {
        json(res, 403, { ok: false, error: 'untrusted request' })
        return
      }
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, error: 'POST required' })
        return
      }
      if (String(req.headers['x-dsh-notify'] ?? '') !== '1') {
        json(res, 403, { ok: false, error: 'missing notification header' })
        return
      }

      let body
      try {
        body = JSON.parse(await readBody(req))
      } catch {
        json(res, 400, { ok: false, error: 'invalid JSON body' })
        return
      }

      const title = clean(body?.title, MAX_TITLE) || APP_NAME
      const text = clean(body?.body, MAX_BODY)
      if (!text) {
        json(res, 400, { ok: false, error: 'body is required' })
        return
      }
      json(res, 200, await showToast(title, text))
    },
  }), 'dsh-notify: Windows toast route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/api/presence',
    handler: async (req, res) => {
      if (!trusted(ctx, req)) {
        json(res, 403, { ok: false, error: 'untrusted request' })
        return
      }
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, error: 'POST required' })
        return
      }
      if (String(req.headers['x-dsh-notify'] ?? '') !== '1') {
        json(res, 403, { ok: false, error: 'missing notification header' })
        return
      }

      let body
      try {
        body = JSON.parse(await readBody(req, 4096))
      } catch {
        json(res, 400, { ok: false, error: 'invalid JSON body' })
        return
      }
      if (!body || typeof body !== 'object') {
        json(res, 400, { ok: false, error: 'invalid presence body' })
        return
      }

      presence.at = Date.now()
      presence.visible = body.visible === true
      presence.focused = body.focused === true
      presence.sessionId = clean(body.sessionId, 240)
      presence.notifyWhenFocused = body.notifyWhenFocused !== false
      json(res, 200, { ok: true })
    },
  }), 'dsh-notify: presence route')
}
