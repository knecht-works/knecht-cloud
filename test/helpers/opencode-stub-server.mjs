// A minimal opencode serve stub for tests: speaks HTTP + SSE exactly like `opencode serve --stdio`.
// Prompt text drives its behaviour so tests can script a turn from the outside.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

const KNOWN_SESSION = 'ses_stub_known'
const REFUSING_SESSION = 'ses_stub_refusing'
const DEFAULT_MODEL = { providerID: 'anthropic', id: 'claude-sonnet-4-5' }
const PASSWORD = process.env.OPENCODE_PASSWORD ?? process.env.OPENCODE_SERVER_PASSWORD ?? ''
const EXPECTED_AUTH = `Basic ${Buffer.from(`opencode:${PASSWORD}`, 'utf8').toString('base64')}`

// Like the real one, it knows only the rules it read at its start or its last reload.
const readRules = () => existsSync('.knecht/opencode/AGENTS.md') ? readFileSync('.knecht/opencode/AGENTS.md', 'utf8') : ''
let rules = readRules()

let counter = 0
const sessions = new Map()
const sseClients = new Set()
let failActiveCount = 0
const pendingPermissions = new Map()
const activeTurns = new Set()
const sessionMessages = new Map()
let cancelHanging = null
let pendingSteer = null

function knownSession(id) {
  if (sessions.has(id)) return sessions.get(id)
  // Each turn is a new process, so a session an earlier one created counts as known too.
  if (id === KNOWN_SESSION || id === REFUSING_SESSION || /^ses_stub_\d+$/.test(id)) {
    const state = { id, model: { ...DEFAULT_MODEL }, cost: 0, synthetic: '' }
    sessions.set(id, state)
    return state
  }
  return null
}

function broadcast(type, data = {}) {
  const frame = `data: ${JSON.stringify({ type, data })}\n\n`
  for (const res of sseClients) res.write(frame)
}

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function runTurn(session, text, command) {
  const sid = session.id
  activeTurns.add(sid)
  try {
    await runTurnInner(session, text, command)
  }
  finally {
    activeTurns.delete(sid)
  }
}

async function runTurnInner(session, text, command) {
  const sid = session.id
  session.noContextUsage = text.includes('NO_CONTEXT_USAGE')
  broadcast('session.execution.started', { sessionID: sid })
  broadcast('session.step.started', { sessionID: sid })

  if (sid === REFUSING_SESSION) {
    broadcast('session.step.ended', { sessionID: sid, finish: 'content-filter' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (command?.name === 'audit') {
    const childId = `ses_child_${++counter}`
    broadcast('session.created', { sessionID: childId, parentID: sid, title: 'Audit the changes' })
    broadcast('experimental.job.updated', { info: { kind: 'subagent', sessionID: sid, childSessionID: childId, agent: 'reviewer', status: 'running' } })
    broadcast('session.execution.started', { sessionID: childId })
    broadcast('session.tool.called', { sessionID: childId, id: 'ct1', name: 'shell', input: { command: 'git diff' } })
    broadcast('session.tool.success', { sessionID: childId, id: 'ct1', content: [{ type: 'text', text: 'diff --git a/x b/x' }] })
    broadcast('session.text.ended', { sessionID: childId, assistantMessageID: 'cm1', text: 'Audit: no findings.' })
    broadcast('session.execution.succeeded', { sessionID: childId })
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: 'The audit found nothing.' })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (command && !text.includes('WRITE_OUTPUT')) {
    broadcast('session.text.delta', {
      sessionID: sid,
      assistantMessageID: 'm0',
      delta: `command: /${command.name} args=${command.args} context=${session.synthetic ? 'yes' : 'no'}`,
    })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('SERVER_PID')) {
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: `pid: ${process.pid}` })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('LOADED_RULES')) {
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: `pid: ${process.pid} ${rules}` })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('BACKGROUND_SHELL')) {
    broadcast('session.tool.called', { sessionID: sid, id: 't_bg', name: 'shell', input: { command: 'npm run dev' } })
    broadcast('session.tool.success', { sessionID: sid, id: 't_bg', content: [{ type: 'text', text: 'listening' }], metadata: { shellID: 'sh_dev', status: 'running' } })
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: 'Dev server started in background.' })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('AUTO_COMPACT')) {
    broadcast('session.compaction.started', { sessionID: sid })
    broadcast('session.compaction.ended', { sessionID: sid, text: 'Summarized earlier messages.' })
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: 'Continued after compaction.' })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('RATE_LIMIT_RETRY')) {
    const now = Date.now()
    const frame = `data: ${JSON.stringify({
      type: 'session.retry.scheduled',
      created: now,
      data: {
        sessionID: sid,
        attempt: 2,
        at: now + 5000,
        error: { type: 'api_error', status: 429, message: 'Provider returned error', response: { body: '{"error":{"message":"Rate limit exceeded"}}' } },
      },
    })}\n\n`
    for (const res of sseClients) res.write(frame)
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: 'Recovered after retry.' })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('PROVIDER_ERROR_BODY')) {
    broadcast('session.execution.failed', {
      sessionID: sid,
      error: { type: 'api_error', status: 429, message: 'Provider returned error', response: { body: '{"error":{"message":"Quota exhausted"}}' } },
    })
    return
  }

  if (text.includes('STEERABLE')) {
    broadcast('session.tool.called', { sessionID: sid, id: 't_wait', name: 'shell', input: { command: 'sleep 1' } })
    const steered = await new Promise((resolve) => {
      pendingSteer = resolve
      cancelHanging = () => resolve(null)
    })
    pendingSteer = null
    cancelHanging = null
    if (steered === null) {
      broadcast('session.execution.interrupted', { sessionID: sid })
      return
    }
    broadcast('session.tool.success', { sessionID: sid, id: 't_wait', content: [] })
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: `steered: ${steered}` })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('DROP_SSE_NO_REPLY')) {
    // Drop SSE and end without creating any new assistant message; only messages from earlier turns exist in history.
    for (const client of [...sseClients]) {
      client.end()
      sseClients.delete(client)
    }
    return
  }

  if (text.includes('DROP_SSE')) {
    // Drop active SSE connections mid-turn, finish execution, and let the client recover via message history.
    for (const client of [...sseClients]) {
      client.end()
      sseClients.delete(client)
    }
    sessionMessages.set(sid, [{ id: 'm_recovered', type: 'assistant', text: 'Recovered after SSE drop.' }])
    if (text.includes('NO_ACTIVE')) failActiveCount = text.includes('NO_ACTIVE_EVER') ? 3 : 1
    return
  }

  if (text.includes('ASK_PERMISSION')) {
    const reqId = `perm_${++counter}`
    const decision = await new Promise((resolve) => {
      pendingPermissions.set(reqId, resolve)
      broadcast('permission.asked', { id: reqId, sessionID: sid })
    })
    broadcast('session.text.delta', {
      sessionID: sid,
      assistantMessageID: 'm0',
      delta: `permission: ${decision === 'always' || decision === 'once' ? 'allow' : 'reject'}`,
    })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  // An interrupt that finds the agent idle is ignored, and its execution starts after it.
  if (text.includes('STARTS_LATE')) {
    broadcast('session.tool.called', { sessionID: sid, id: 't_wait', name: 'shell', input: { command: 'sleep 600' } })
    await new Promise((resolve) => {
      cancelHanging = resolve
    })
    const interrupted = new Promise((resolve) => {
      cancelHanging = resolve
    })
    broadcast('session.execution.started', { sessionID: sid })
    await interrupted
    broadcast('session.execution.interrupted', { sessionID: sid })
    return
  }

  // An interrupt ends only the main agent's own execution: an idle one answers nothing, and the subagent never ends.
  if (text.includes('ENDLESS_SUBAGENT')) {
    const openSubagent = () => {
      const childId = `ses_child_${++counter}`
      broadcast('session.tool.called', { sessionID: sid, id: 't_sub', name: 'subagent', input: { description: 'Endless job' } })
      broadcast('session.created', { sessionID: childId, parentID: sid, title: 'Endless job' })
      broadcast('session.tool.success', { sessionID: sid, id: 't_sub', content: [], metadata: { sessionID: childId, status: 'running' } })
      broadcast('session.execution.started', { sessionID: childId })
      broadcast('session.tool.called', { sessionID: childId, id: 'ct1', name: 'shell', input: { command: 'sleep 600' } })
    }
    const interrupted = new Promise((resolve) => {
      cancelHanging = resolve
    })
    if (text.includes('OPENS_LATE')) {
      broadcast('session.tool.called', { sessionID: sid, id: 't_wait', name: 'shell', input: { command: 'sleep 600' } })
      await interrupted
      openSubagent()
      broadcast('session.execution.succeeded', { sessionID: sid })
      return
    }
    openSubagent()
    if (text.includes('MAIN_BUSY')) {
      await interrupted
      broadcast('session.execution.interrupted', { sessionID: sid })
      return
    }
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  if (text.includes('SLOW_SUBAGENT')) {
    const childId = `ses_child_${++counter}`
    broadcast('session.tool.called', { sessionID: sid, id: 't_sub', name: 'subagent', input: { description: 'Review diff' } })
    broadcast('session.created', { sessionID: childId, parentID: sid, title: 'Reviewer' })
    broadcast('session.tool.success', { sessionID: sid, id: 't_sub', content: [{ type: 'text', text: 'The subagent is working in the background. DO NOT poll.' }], metadata: { sessionID: childId, status: 'running' } })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    // Parent finishes Turn 1 while the child subagent is still running in the background.
    broadcast('session.execution.succeeded', { sessionID: sid })

    await delay(50)
    broadcast('session.execution.started', { sessionID: childId })
    broadcast('session.tool.called', { sessionID: childId, id: 'ct1', name: 'shell', input: { command: 'git diff' } })
    await delay(50)
    broadcast('session.tool.success', { sessionID: childId, id: 'ct1', content: [{ type: 'text', text: 'diff --git a/x b/x' }] })
    broadcast('session.text.ended', { sessionID: childId, assistantMessageID: 'cm1', text: 'No issues found.' })
    broadcast('session.execution.succeeded', { sessionID: childId })

    await delay(30)
    broadcast('session.execution.started', { sessionID: sid })
    broadcast('session.step.started', { sessionID: sid })
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm_final', delta: 'Review complete: looks good.' })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }

  broadcast('session.tool.called', { sessionID: sid, id: 't1', name: 'read', metadata: { title: 'Read AGENTS.md' } })
  broadcast('session.tool.success', { sessionID: sid, id: 't1', content: [{ type: 'text', text: 'secret file contents' }], metadata: { truncated: false } })

  if (text.includes('HANG')) {
    await new Promise((resolve) => {
      cancelHanging = resolve
    })
    cancelHanging = null
    broadcast('session.execution.interrupted', { sessionID: sid })
    return
  }
  if (text.includes('EXIT')) process.exit(3)
  if (text.includes('REFUSE')) {
    broadcast('session.step.ended', { sessionID: sid, finish: 'content-filter' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }
  if (text.includes('OUT_OF_TOKENS')) {
    broadcast('session.step.ended', { sessionID: sid, finish: 'length' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }
  if (text.includes('WHICH_MODEL')) {
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: `model: ${session.model.providerID}/${session.model.id}` })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }
  if (text.includes('ECHO_PROMPT')) {
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: text })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }
  if (text.includes('SAW_NOTES')) {
    broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm0', delta: `notes: ${text.includes('Since your last turn') ? 'yes' : 'no'}` })
    broadcast('session.step.ended', { sessionID: sid, finish: 'stop' })
    broadcast('session.execution.succeeded', { sessionID: sid })
    return
  }
  if (text.includes('PREVIEW_REQUEST')) {
    broadcast('session.tool.called', { sessionID: sid, id: 't7', name: 'shell', input: { command: 'knecht-preview "check the footer"' } })
    broadcast('session.tool.success', { sessionID: sid, id: 't7', content: [] })
  }
  if (text.includes('READ_PATH')) {
    broadcast('session.tool.called', { sessionID: sid, id: 't8', name: 'read', metadata: { title: 'README.md', locations: ['/var/www/html/README.md'] } })
    broadcast('session.tool.success', { sessionID: sid, id: 't8', content: [] })
  }
  if (text.includes('SILENT_COMMAND')) {
    broadcast('session.tool.input.started', { sessionID: sid, id: 't10', name: 'shell' })
    broadcast('session.tool.called', { sessionID: sid, id: 't10', name: 'shell', input: { command: 'git add -A' } })
    broadcast('session.tool.success', { sessionID: sid, id: 't10', content: [], metadata: { status: 'completed', truncated: false, exit: 0 } })
    broadcast('session.tool.called', { sessionID: sid, id: 't11', name: 'shell', input: { command: 'echo hi' } })
    broadcast('session.tool.success', { sessionID: sid, id: 't11', content: [{ type: 'text', text: 'hi\n' }], metadata: { exit: 0 } })
  }
  if (text.includes('MCP_CODE')) {
    broadcast('session.tool.called', { sessionID: sid, id: 't12', name: 'execute', input: { code: 'await tools["knecht-browser"].browser_navigate({url}); const s = await tools["knecht-browser"].browser_take_screenshot({}); return tools.context7[\'resolve-library-id\']({query: "bun"})' } })
    broadcast('session.tool.success', { sessionID: sid, id: 't12', content: [] })
    broadcast('session.tool.called', { sessionID: sid, id: 't13', name: 'execute', input: { code: 'return (await search({query: "browser"})).items' } })
    broadcast('session.tool.success', { sessionID: sid, id: 't13', content: [] })
  }
  if (text.includes('BIG_OUTPUT')) {
    broadcast('session.tool.called', { sessionID: sid, id: 't9', name: 'shell', input: { command: 'cat big.log' } })
    broadcast('session.tool.success', { sessionID: sid, id: 't9', content: [{ type: 'text', text: 'x'.repeat(10_000) }] })
  }

  // Knecht's output contract names the file; the prompt supplies what to put in it.
  const out = /WRITE_OUTPUT (.+)$/m.exec(text)
  const file = /to the file `([^`]+)`/.exec(text)
  if (out && file) writeFileSync(file[1], out[1])

  broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm1', delta: 'Thinking about it.' })
  broadcast('session.tool.called', { sessionID: sid, id: 't2', name: 'shell', input: { command: 'npm test' } })
  broadcast('session.tool.success', { sessionID: sid, id: 't2', content: [], metadata: { diff: { path: 'package.json', oldText: 'a', newText: 'b' } } })
  broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm2', delta: 'Hello from ' })
  broadcast('session.text.delta', { sessionID: sid, assistantMessageID: 'm2', delta: `stub (${text.includes('LOADED') ? 'loaded' : 'fresh'})` })
  session.cost = 0.05
  broadcast('session.step.ended', { sessionID: sid, finish: 'stop', cost: 0.05, tokens: { input: 1000, output: 200 } })
  // opencode reports the whole session's tokens here, summed over every step.
  broadcast('session.usage.updated', { sessionID: sid, cost: 0.05, tokens: { input: 90000, output: 9000, reasoning: 0, cache: { read: 500000, write: 1000 } } })
  broadcast('session.execution.succeeded', { sessionID: sid })
}

const server = createServer(async (req, res) => {
  if (PASSWORD && req.headers.authorization !== EXPECTED_AUTH) {
    sendJson(res, 401, { message: 'Unauthorized' })
    return
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname

  if (req.method === 'GET' && path === '/api/event') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    })
    sseClients.add(res)
    res.write(`data: ${JSON.stringify({ type: 'server.connected', data: {} })}\n\n`)
    req.on('close', () => sseClients.delete(res))
    return
  }

  if (req.method === 'GET' && path === '/api/model') {
    sendJson(res, 200, {
      data: [
        { id: 'claude-sonnet-4-5', providerID: 'anthropic', limit: { context: 200000 } },
        { id: 'claude-opus-4-6', providerID: 'anthropic', limit: { context: 200000 } },
      ],
    })
    return
  }

  if (req.method === 'POST' && path === '/api/location/reload') {
    const next = readRules()
    if (next.includes('RELOAD_FAILS')) return sendJson(res, 503, { message: 'reload failed' })
    rules = next
    res.writeHead(204)
    res.end()
    return
  }

  if (req.method === 'GET' && path === '/api/session/active') {
    if (failActiveCount > 0) {
      failActiveCount--
      sendJson(res, 500, { error: 'unavailable' })
      return
    }
    const active = Object.fromEntries([...activeTurns].map(id => [id, true]))
    sendJson(res, 200, { data: active })
    return
  }

  if (req.method === 'POST' && path === '/api/session') {
    const body = await readJson(req)
    const id = `ses_stub_${++counter}`
    const state = { id, model: body.model ?? { ...DEFAULT_MODEL }, cost: 0, synthetic: '' }
    sessions.set(id, state)
    sendJson(res, 200, { data: { id: state.id, model: state.model, cost: state.cost } })
    return
  }

  let match = /^\/api\/session\/([^/]+)$/.exec(path)
  if (req.method === 'GET' && match) {
    const session = knownSession(decodeURIComponent(match[1]))
    if (!session) {
      sendJson(res, 404, { message: `unknown session ${decodeURIComponent(match[1])}` })
      return
    }
    sendJson(res, 200, { data: { id: session.id, model: session.model, cost: session.cost } })
    return
  }

  match = /^\/api\/session\/([^/]+)\/model$/.exec(path)
  if (req.method === 'POST' && match) {
    const session = knownSession(decodeURIComponent(match[1]))
    if (!session) {
      sendJson(res, 404, { message: 'Session not found' })
      return
    }
    const body = await readJson(req)
    session.model = body.model
    res.writeHead(204)
    res.end()
    return
  }

  match = /^\/api\/session\/([^/]+)\/synthetic$/.exec(path)
  if (req.method === 'POST' && match) {
    const session = knownSession(decodeURIComponent(match[1]))
    if (!session) {
      sendJson(res, 404, { message: 'Session not found' })
      return
    }
    const body = await readJson(req)
    session.synthetic = body.text ?? ''
    sendJson(res, 200, { data: { id: `msg_${++counter}` } })
    return
  }

  match = /^\/api\/session\/([^/]+)\/message$/.exec(path)
  if (req.method === 'GET' && match) {
    const sid = decodeURIComponent(match[1])
    sendJson(res, 200, { data: sessionMessages.get(sid) ?? [] })
    return
  }

  match = /^\/api\/session\/([^/]+)\/prompt$/.exec(path)
  if (req.method === 'POST' && match) {
    const session = knownSession(decodeURIComponent(match[1]))
    if (!session) {
      sendJson(res, 404, { message: 'Session not found' })
      return
    }
    const body = await readJson(req)
    sendJson(res, 200, { data: { id: `msg_${++counter}` } })
    if (activeTurns.has(session.id) && pendingSteer) {
      pendingSteer(body.text ?? '')
      return
    }
    setImmediate(() => void runTurn(session, body.text ?? '', null))
    return
  }

  match = /^\/api\/session\/([^/]+)\/command$/.exec(path)
  if (req.method === 'POST' && match) {
    const session = knownSession(decodeURIComponent(match[1]))
    if (!session) {
      sendJson(res, 404, { message: 'Session not found' })
      return
    }
    const body = await readJson(req)
    res.writeHead(204)
    res.end()
    setImmediate(() => void runTurn(session, `${body.text ?? ''}\n\n${session.synthetic}`, { name: body.name ?? '', args: body.text ?? '' }))
    return
  }

  match = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path)
  if (req.method === 'POST' && match) {
    cancelHanging?.()
    sendJson(res, 200, { interrupted: true })
    return
  }

  match = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(path)
  if (req.method === 'POST' && match) {
    const reqId = decodeURIComponent(match[2])
    const body = await readJson(req)
    pendingPermissions.get(reqId)?.(body.decision)
    pendingPermissions.delete(reqId)
    res.writeHead(204)
    res.end()
    return
  }

  match = /^\/api\/experimental\/session\/([^/]+)\/context\/usage$/.exec(path)
  if (req.method === 'GET' && match) {
    const session = knownSession(decodeURIComponent(match[1]))
    if (session?.noContextUsage) {
      sendJson(res, 404, { message: 'Not found' })
      return
    }
    sendJson(res, 200, { data: { window: { measured: 1300, limit: 200000, model: session?.model } } })
    return
  }

  sendJson(res, 404, { message: `Not found: ${req.method} ${path}` })
})

server.listen(0, '127.0.0.1', () => {
  const addr = server.address()
  process.stdout.write(`${JSON.stringify({ url: `http://0.0.0.0:${addr.port}` })}\n`)
})

process.stdin.resume()
process.stdin.on('end', () => {
  server.close(() => process.exit(0))
  process.exit(0)
})
