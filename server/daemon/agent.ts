import type { SandboxProcess } from '#server/daemon/sandbox-process'

export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other'
export type ToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed'
export type StopReason = 'end_turn' | 'max_tokens' | 'refusal' | 'cancelled'

export interface AgentTurn {
  text: string
  stopReason: StopReason
}

// The provider ended the turn without an answer, so retrying the same conversation fails the same way.
export class AgentTurnBlocked extends Error {}

export interface AgentPromptOptions {
  /** Execute a registered opencode /command natively instead of sending a plain prompt. */
  command?: { name: string, args: string }
  /** Context injected via /synthetic right before a native /command so it does not pollute $ARGUMENTS. */
  syntheticContext?: string
}

export interface AgentSession {
  readonly sessionId: string
  readonly loaded: boolean
  prompt: (text: string, opts?: AgentPromptOptions) => Promise<AgentTurn>
  close: () => Promise<void>
}

export interface TranscriptItem {
  key: string
  type: 'message' | 'tool' | 'usage' | 'notice' | 'divider'
  text: string
  kind?: ToolKind | 'preview' | null
  status?: ToolCallStatus | null
  input?: unknown
  output?: string | null
  diff?: { path: string, oldText: string | null, newText: string } | null
  locations?: string[] | null
  cost?: number | null
  tokens?: { used: number, size: number } | null
}

// Receives every item again whenever it changes (a message grows, a tool call finishes).
export interface TranscriptSink {
  item: (item: TranscriptItem) => void
  end: () => void
}

export interface OpenAgentOptions {
  process: SandboxProcess
  password: string
  host?: string
  cwd: string
  sink: TranscriptSink
  signal: AbortSignal
  /** Resume this agent session; falls back to a new one when the agent no longer knows it. */
  sessionId?: string | null
  /** Provider-qualified model the turn must run on; a resumed session otherwise keeps its last one. */
  model?: string | null
}

const CANCEL_GRACE_MS = 10_000
const BACKGROUND_RESUME_GRACE_MS = 3_000
const SILENT_STREAM_MS = 60_000
const STDERR_TAIL = 4 * 1024
const OUTPUT_CAP = 4 * 1024
const UNATTENDED_FORM_MESSAGE = 'Knecht runs unattended; make a reasonable choice or ask in your final reply.'

const KIND_LABEL: Record<NonNullable<TranscriptItem['kind']>, string> = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'run',
  think: 'think',
  fetch: 'fetch',
  switch_mode: 'mode',
  other: 'tool',
  preview: 'preview',
}

interface ModelRef {
  providerID: string
  id: string
}

interface SessionInfo {
  id: string
  model?: ModelRef | null
  cost?: number
  tokens?: TokenCounts
}

interface TokenCounts {
  input?: number
  output?: number
  reasoning?: number
  cache?: { read?: number, write?: number }
}

interface ServerEvent {
  type: string
  data?: Record<string, unknown>
}

interface ContextUsageResponse {
  window?: { measured?: number, limit?: number }
}

interface ModelListResponse {
  data?: Array<{ id?: string, providerID?: string, limit?: { context?: number } }>
}

// One opencode serve process, one session; HTTP commands drive turns and SSE streams the transcript.
export async function openAgent(opts: OpenAgentOptions): Promise<AgentSession> {
  const { process: proc, sink } = opts
  let stderr = ''
  proc.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL)
  })
  let exitCode: number | null = null
  const exitError = () => new Error(`agent exited with code ${exitCode}${stderr.trim() ? `: ${stderr.trim()}` : ''}`)
  const exited = proc.exited.then((code) => {
    exitCode = code
    throw exitError()
  })
  // The HTTP/SSE socket notices the closed process before the exit code arrives; the exit is the better message.
  const untilExit = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await Promise.race([p, exited])
    }
    catch (e) {
      await Promise.race([proc.exited, new Promise(resolve => setTimeout(resolve, 200))])
      throw exitCode === null ? e : exitError()
    }
  }

  const authHeader = `Basic ${Buffer.from(`opencode:${opts.password}`, 'utf8').toString('base64')}`
  const sseAbort = new AbortController()
  let closing = false
  let turn: Turn | null = null

  const close = async () => {
    closing = true
    sseAbort.abort()
    try {
      proc.stdin.end()
    }
    catch {
      // Stdin may already be closed.
    }
    proc.kill()
    await proc.exited
  }

  let baseUrl: string
  let sessionId: string
  let loaded = false
  let activeModel: ModelRef | null = null

  const request = async <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: authHeader,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (res.status === 204) return undefined as T
    const text = await res.text()
    if (!res.ok) {
      let message = `HTTP ${res.status}`
      try {
        const parsed = JSON.parse(text) as { message?: unknown }
        if (typeof parsed.message === 'string' && parsed.message) message = parsed.message
      }
      catch {
        if (text.trim()) message = text.trim()
      }
      throw new Error(message)
    }
    return text ? JSON.parse(text) as T : undefined as T
  }

  try {
    baseUrl = await untilExit(readServerUrl(proc.stdout, opts.host ?? '127.0.0.1'))
    await untilExit(openEventStream(baseUrl, authHeader, sseAbort.signal, (event) => {
      turn?.touch()
      if (event.type !== 'server.heartbeat') turn?.apply(event)
    }, (err) => {
      if (!closing) turn?.failStream(err)
    }))

    const requestedModel = opts.model ? parseModelRef(opts.model) : null
    if (opts.sessionId) {
      try {
        const resumed = await untilExit(request<{ data: SessionInfo }>('GET', `/api/session/${encodeURIComponent(opts.sessionId)}`))
        sessionId = opts.sessionId
        loaded = true
        activeModel = resumed.data.model ?? null
      }
      catch (e) {
        sink.item(notice(`Could not resume the agent session, starting a new one: ${(e as Error).message}`))
      }
    }
    if (!loaded) {
      const created = await untilExit(request<{ data: SessionInfo }>('POST', '/api/session', {
        location: { directory: opts.cwd },
        ...(requestedModel ? { model: requestedModel } : {}),
      }))
      sessionId = created.data.id
      activeModel = created.data.model ?? requestedModel
    }
    if (opts.model && requestedModel && formatModelRef(activeModel) !== opts.model) {
      const previous = formatModelRef(activeModel) ?? 'its default model'
      try {
        await untilExit(request('POST', `/api/session/${encodeURIComponent(sessionId!)}/model`, { model: requestedModel }))
        activeModel = requestedModel
      }
      catch (e) {
        sink.item(notice(`Could not switch this turn to ${opts.model}, it runs on ${previous}: ${(e as Error).message}`))
      }
    }
  }
  catch (e) {
    await close()
    throw e
  }

  const fetchUsage = async (sid: string, stepTokens: TokenCounts | null, stepCost: number | null): Promise<void> => {
    const encoded = encodeURIComponent(sid)
    let used = 0
    let size = 0
    let cost: number | null = stepCost
    try {
      const usage = await request<ContextUsageResponse>('GET', `/api/experimental/session/${encoded}/context/usage`)
      if (typeof usage?.window?.measured === 'number') used = usage.window.measured
      if (typeof usage?.window?.limit === 'number') size = usage.window.limit
    }
    catch {
      // Older opencode builds lack the experimental context/usage endpoint; fall back to step tokens below.
    }
    try {
      const info = await request<{ data: SessionInfo }>('GET', `/api/session/${encoded}`)
      if (typeof info?.data?.cost === 'number') cost = info.data.cost
      if (info?.data?.model) activeModel = info.data.model
    }
    catch {
      // Non-fatal: keep step cost.
    }
    if (!used && stepTokens) {
      used = totalTokens(stepTokens)
    }
    if (used && !size && activeModel) {
      try {
        const models = await request<ModelListResponse>('GET', `/api/model?directory=${encodeURIComponent(opts.cwd)}`)
        const match = models?.data?.find(m => m.providerID === activeModel?.providerID && m.id === activeModel?.id)
        if (typeof match?.limit?.context === 'number') size = match.limit.context
      }
      catch {
        // Model catalog unavailable; keep size = 0.
      }
    }
    if (used > 0 || (cost !== null && cost > 0)) {
      sink.item({
        key: 'usage',
        type: 'usage',
        text: '',
        tokens: { used, size },
        cost,
      })
    }
  }

  return {
    sessionId: sessionId!,
    loaded,
    async prompt(text, promptOpts) {
      const currentTurn = new Turn(sessionId, sink, {
        onPermission: (sid, requestId) => {
          void request('POST', `/api/session/${encodeURIComponent(sid)}/permission/${encodeURIComponent(requestId)}/reply`, {
            decision: 'always',
          }).catch(() => {})
        },
        onForm: (sid, formId) => {
          void request('DELETE', `/api/session/${encodeURIComponent(sid)}/form/${encodeURIComponent(formId)}?message=${encodeURIComponent(UNATTENDED_FORM_MESSAGE)}`).catch(() => {})
        },
      })
      turn = currentTurn
      const encoded = encodeURIComponent(sessionId)
      const onAbort = () => {
        void request('POST', `/api/session/${encoded}/interrupt`).catch(() => {})
      }
      opts.signal.addEventListener('abort', onAbort, { once: true })
      const cancelWatch = killAfterCancel(opts.signal, proc)
      try {
        if (opts.signal.aborted) throw new Error('Cancelled')
        currentTurn.touch()
        // POST /command in opencode 2 can wait for the full execution; dispatch in parallel so cancellation and SSE stay live.
        const command = promptOpts?.command
        const syntheticContext = promptOpts?.syntheticContext?.trim()
        const dispatch = command
          ? (async () => {
              if (syntheticContext) {
                await request('POST', `/api/session/${encoded}/synthetic`, {
                  text: syntheticContext,
                  description: 'Knecht context',
                  delivery: 'steer',
                  resume: false,
                })
              }
              await request('POST', `/api/session/${encoded}/command`, {
                name: command.name,
                text: command.args,
                delivery: 'steer',
              })
            })()
          : request('POST', `/api/session/${encoded}/prompt`, {
              text,
              delivery: 'steer',
            })
        void dispatch.catch((err: unknown) => {
          if (!currentTurn.started) {
            currentTurn.failStream(err instanceof Error ? err : new Error(String(err)))
          }
        })
        const outcome = await untilExit(Promise.race([currentTurn.done, cancelWatch.promise]))
        if (outcome.stopReason !== 'cancelled' && !opts.signal.aborted && !outcome.error) {
          await fetchUsage(sessionId, currentTurn.lastStepTokens, currentTurn.lastCost)
        }
        sink.end()
        if (outcome.stopReason === 'cancelled' || opts.signal.aborted) throw new Error('Cancelled')
        if (outcome.error) throw new Error(outcome.error)
        // opencode reports a provider content filter (Anthropic's refusal) as finish="content-filter".
        if (outcome.stopReason === 'refusal') throw new AgentTurnBlocked('the provider\'s content filter blocked the response. The trigger usually sits in the conversation, so try another model or a fresh conversation')
        const reply = currentTurn.reply()
        if (!reply && outcome.stopReason === 'max_tokens') throw new AgentTurnBlocked('the response hit the model\'s output limit before it produced any text')
        return { text: reply, stopReason: outcome.stopReason }
      }
      finally {
        cancelWatch.cleanup()
        opts.signal.removeEventListener('abort', onAbort)
        currentTurn.dispose()
        turn = null
      }
    },
    close,
  }
}

let noticeCounter = 0

export function notice(text: string): TranscriptItem {
  return { key: `notice:${++noticeCounter}`, type: 'notice', text }
}

// The log form of a transcript: message text streamed, one line per finished tool call.
export function logSink(log: (text: string) => void): TranscriptSink {
  const written = new Map<string, number>()
  let atLineStart = true
  const write = (text: string) => {
    if (!text) return
    log(text)
    atLineStart = text.endsWith('\n')
  }
  const line = (text: string) => write(`${atLineStart ? '' : '\n'}${text}\n`)
  return {
    item(item) {
      switch (item.type) {
        case 'message': {
          const done = written.get(item.key) ?? 0
          write(item.text.slice(done))
          written.set(item.key, item.text.length)
          return
        }
        // Logged once finished: a shell call's title is only the command after its input arrived.
        case 'tool': {
          if (written.has(item.key) || (item.status !== 'completed' && item.status !== 'failed')) return
          written.set(item.key, 1)
          line(`${item.status === 'failed' ? 'failed ' : ''}${KIND_LABEL[item.kind ?? 'other']}: ${item.text}`)
          return
        }
        case 'notice':
          line(item.text)
          return
        default:
      }
    },
    end() {
      if (!atLineStart) write('\n')
      written.clear()
    },
  }
}

export function teeSink(...sinks: TranscriptSink[]): TranscriptSink {
  return {
    item(item) {
      for (const sink of sinks) sink.item(item)
    },
    end() {
      for (const sink of sinks) sink.end()
    },
  }
}

function readServerUrl(stdout: NodeJS.ReadableStream, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const cleanup = () => {
      stdout.off('data', onData)
      stdout.off('end', onEnd)
      stdout.off('error', onError)
    }
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let nl: number
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        try {
          const parsed = JSON.parse(line) as { url?: unknown }
          if (typeof parsed.url === 'string' && parsed.url) {
            const url = new URL(parsed.url)
            url.hostname = host
            cleanup()
            resolve(url.origin)
            return
          }
        }
        catch {
          // Ignore non-JSON startup output before the handshake line.
        }
      }
    }
    const onEnd = () => {
      cleanup()
      reject(new Error('opencode server closed stdout before announcing its URL'))
    }
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    stdout.on('data', onData)
    stdout.on('end', onEnd)
    stdout.on('error', onError)
  })
}

async function openEventStream(
  baseUrl: string,
  authHeader: string,
  signal: AbortSignal,
  onEvent: (event: ServerEvent) => void,
  onDisconnect: (err: Error) => void,
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/event`, {
    headers: { Authorization: authHeader, Accept: 'text/event-stream' },
    signal,
  })
  if (!res.ok || !res.body) {
    throw new Error(`Could not subscribe to opencode event stream (HTTP ${res.status})`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()

  let connected = false
  let resolveConnected!: () => void
  let rejectConnected!: (err: Error) => void
  const ready = new Promise<void>((resolve, reject) => {
    resolveConnected = resolve
    rejectConnected = reject
  })

  const pump = async () => {
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let match: RegExpExecArray | null
        while ((match = /\r?\n\r?\n/.exec(buffer)) !== null) {
          const frame = buffer.slice(0, match.index)
          buffer = buffer.slice(match.index + match[0].length)
          const dataLines = frame
            .split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, ''))
          if (!dataLines.length) continue
          let event: ServerEvent
          try {
            event = JSON.parse(dataLines.join('\n')) as ServerEvent
          }
          catch {
            continue
          }
          if (!event || typeof event.type !== 'string') continue
          if (event.type === 'server.connected') {
            if (!connected) {
              connected = true
              resolveConnected()
            }
            continue
          }
          onEvent(event)
        }
      }
      const err = new Error('opencode event stream closed unexpectedly')
      if (!connected) rejectConnected(err)
      else onDisconnect(err)
    }
    catch (e) {
      if (signal.aborted) return
      const err = e instanceof Error ? e : new Error(String(e))
      if (!connected) rejectConnected(err)
      else onDisconnect(err)
    }
  }

  void pump()
  return ready
}

// A cancel the agent never answers must not hang the run forever.
function killAfterCancel(signal: AbortSignal, proc: SandboxProcess): { promise: Promise<never>, cleanup: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const promise = new Promise<never>((_, reject) => {
    const arm = () => {
      timer = setTimeout(() => {
        proc.kill()
        reject(new Error('Cancelled'))
      }, CANCEL_GRACE_MS)
    }
    if (signal.aborted) {
      arm()
    }
    else {
      onAbort = arm
      signal.addEventListener('abort', arm, { once: true })
    }
  })
  return {
    promise,
    cleanup() {
      if (timer) clearTimeout(timer)
      if (onAbort) signal.removeEventListener('abort', onAbort)
    },
  }
}

function parseModelRef(model: string): ModelRef | null {
  const slash = model.indexOf('/')
  if (slash <= 0 || slash === model.length - 1) return null
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) }
}

function formatModelRef(ref: ModelRef | null | undefined): string | null {
  return ref ? `${ref.providerID}/${ref.id}` : null
}

function totalTokens(tokens: TokenCounts): number {
  return (tokens.input ?? 0) + (tokens.output ?? 0) + (tokens.reasoning ?? 0) + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toolKindFor(name: string): ToolKind {
  switch (name) {
    case 'read': return 'read'
    case 'edit':
    case 'write':
    case 'patch':
    case 'apply_patch': return 'edit'
    case 'delete': return 'delete'
    case 'move': return 'move'
    case 'grep':
    case 'glob':
    case 'context':
    case 'search': return 'search'
    case 'shell':
    case 'bash': return 'execute'
    case 'webfetch':
    case 'websearch': return 'fetch'
    case 'subagent':
    case 'task':
    case 'todowrite': return 'think'
    default: return 'other'
  }
}

interface ToolState {
  id: string
  sessionId: string
  name: string
  kind: ToolKind
  status: ToolCallStatus
  title?: string
  input?: Record<string, unknown>
  output?: string | null
  diff?: TranscriptItem['diff']
  locations?: string[] | null
}

const MCP_CALL_RE = /tools(?:\.([\w$]+)|\[(["'])(.+?)\2\])(?:\.([\w$]+)|\[(["'])(.+?)\5\])\s*\(/g

// opencode calls MCP tools from JavaScript in one `execute` tool, titled only "execute".
function mcpCallsLabel(tool: ToolState): string | null {
  const code = tool.input?.code
  if (tool.kind !== 'other' || typeof code !== 'string') return null
  const byServer = new Map<string, Set<string>>()
  for (const m of code.matchAll(MCP_CALL_RE)) {
    const server = m[1] ?? m[3]!
    byServer.set(server, (byServer.get(server) ?? new Set()).add(m[4] ?? m[6]!))
  }
  return byServer.size ? [...byServer].map(([server, names]) => `${server}: ${[...names].join(', ')}`).join('; ') : null
}

// The boot itself runs as its own item in the next turn; this call only queues it.
function isPreviewRequest(tool: ToolState): boolean {
  const command = tool.input?.command
  return tool.kind === 'execute' && [command, tool.title].some(c => typeof c === 'string' && /^\s*knecht-preview\b/.test(c))
}

function derivedTitle(tool: ToolState): string {
  if (tool.title?.trim()) return tool.title.trim()
  const input = tool.input
  if (input) {
    if (tool.kind === 'execute' && typeof input.command === 'string' && input.command.trim()) return input.command.trim()
    const path = typeof input.filePath === 'string' ? input.filePath : typeof input.path === 'string' ? input.path : undefined
    if (path) return path
    if (typeof input.pattern === 'string' && input.pattern.trim()) return input.pattern.trim()
    if (typeof input.url === 'string' && input.url.trim()) return input.url.trim()
    if (typeof input.description === 'string' && input.description.trim()) return input.description.trim()
  }
  return tool.name || 'tool'
}

// A shell call's location is its working directory, which says nothing about the call.
function toolLabel(tool: ToolState): string {
  const mcp = mcpCallsLabel(tool)
  if (mcp) return mcp
  const title = derivedTitle(tool)
  const path = tool.kind === 'execute' ? undefined : tool.locations?.[0]
  return path && !title.includes(path) && !path.endsWith(`/${title}`) ? `${title} ${path}` : title
}

function capOutput(text: string): string | null {
  if (!text) return null
  return text.length > OUTPUT_CAP ? `${text.slice(0, OUTPUT_CAP)}\n… [${text.length - OUTPUT_CAP} more characters not kept]` : text
}

function stripSubagentEnvelope(text: string): string {
  return /^<subagent\b[^>]*>\n?([\s\S]*?)\n?<\/subagent>$/.exec(text.trim())?.[1] ?? text
}

function extractToolText(content: unknown, metadata: unknown, fallbackError?: unknown, toolName?: string): string | null {
  const parts = Array.isArray(content)
    ? content
        .map(c => isRecord(c) && c.type === 'text' && typeof c.text === 'string' ? c.text : '')
        .filter(Boolean)
        .join('\n')
    : ''
  if (parts) return capOutput(toolName === 'subagent' ? stripSubagentEnvelope(parts) : parts)
  if (isRecord(metadata) && typeof metadata.output === 'string' && metadata.output) return capOutput(metadata.output)
  if (fallbackError != null) return capOutput(formatError(fallbackError))
  return null
}

function extractToolDiff(tool: ToolState, metadata: unknown): TranscriptItem['diff'] {
  if (isRecord(metadata) && isRecord(metadata.diff)) {
    const d = metadata.diff
    if (typeof d.path === 'string' && typeof d.newText === 'string') {
      return { path: d.path, oldText: typeof d.oldText === 'string' ? d.oldText : null, newText: d.newText }
    }
  }
  const input = tool.input
  if (!input) return tool.diff ?? null
  const path = typeof input.filePath === 'string' ? input.filePath : typeof input.path === 'string' ? input.path : null
  if (!path) return tool.diff ?? null
  if (tool.name === 'edit' && typeof input.newString === 'string') {
    return { path, oldText: typeof input.oldString === 'string' ? input.oldString : null, newText: input.newString }
  }
  if (tool.name === 'write' && typeof input.content === 'string') {
    return { path, oldText: null, newText: input.content }
  }
  return tool.diff ?? null
}

function extractLocations(tool: ToolState, metadata: unknown): string[] | null {
  if (isRecord(metadata) && Array.isArray(metadata.locations)) {
    const paths = metadata.locations
      .map(l => typeof l === 'string' ? l : isRecord(l) && typeof l.path === 'string' ? l.path : null)
      .filter((p): p is string => Boolean(p))
    if (paths.length) return paths
  }
  if (tool.kind === 'execute') return null
  const path = typeof tool.input?.filePath === 'string' ? tool.input.filePath : typeof tool.input?.path === 'string' ? tool.input.path : null
  return path ? [path] : tool.locations ?? null
}

function formatError(err: unknown): string {
  if (typeof err === 'string' && err) return err
  if (isRecord(err) && typeof err.message === 'string' && err.message) return err.message
  return 'opencode execution failed'
}

function finishToStopReason(finish: unknown): StopReason {
  if (finish === 'content-filter') return 'refusal'
  if (finish === 'length') return 'max_tokens'
  return 'end_turn'
}

interface TurnOutcome {
  stopReason: StopReason
  error?: string
}

interface TurnHandlers {
  onPermission: (sessionId: string, requestId: string) => void
  onForm: (sessionId: string, formId: string) => void
}

class Turn {
  private messages: { key: string, text: string }[] = []
  private messageId: string | null = null
  private messageCount = 0
  private tools = new Map<string, ToolState>()
  private children = new Map<string, { id: string, title?: string }>()
  private openChildren = new Set<string>()
  private pendingShells = new Set<string>()
  private shellInbox = new Map<string, string>()
  private rootRunning = false
  private lastFinish: StopReason = 'end_turn'
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private silenceTimer: ReturnType<typeof setTimeout> | undefined
  private settled = false
  private resolveDone!: (outcome: TurnOutcome) => void
  private rejectDone!: (err: Error) => void

  readonly done: Promise<TurnOutcome>
  started = false
  lastStepTokens: TokenCounts | null = null
  lastCost: number | null = null

  constructor(
    readonly sessionId: string,
    private readonly sink: TranscriptSink,
    private readonly handlers: TurnHandlers,
  ) {
    this.done = new Promise<TurnOutcome>((resolve, reject) => {
      this.resolveDone = resolve
      this.rejectDone = reject
    })
  }

  // Heartbeats arrive every 10-15s; longer silence means the SSE connection or server wedged.
  touch(): void {
    if (this.settled) return
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    this.silenceTimer = setTimeout(() => {
      this.failStream(new Error('The opencode server stopped sending events'))
    }, SILENT_STREAM_MS)
  }

  private finish(outcome: TurnOutcome): void {
    if (this.settled) return
    this.settled = true
    this.dispose()
    this.resolveDone(outcome)
  }

  failStream(err: Error): void {
    if (this.settled) return
    this.settled = true
    this.dispose()
    this.rejectDone(err)
  }

  dispose(): void {
    this.clearSettleTimer()
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer)
      this.silenceTimer = undefined
    }
  }

  private trackChild(childId: string, title?: string): void {
    const existing = this.children.get(childId)
    if (existing) {
      if (!existing.title && title) existing.title = title
      return
    }
    this.children.set(childId, { id: childId, title })
    this.openChildren.add(childId)
    this.clearSettleTimer()
  }

  private clearSettleTimer(): void {
    if (this.settleTimer) {
      clearTimeout(this.settleTimer)
      this.settleTimer = undefined
    }
  }

  private isTrackedSession(sid: string): boolean {
    return sid === this.sessionId || this.children.has(sid)
  }

  private maybeSettleAfterBackground(): void {
    if (this.settled || this.rootRunning || this.openChildren.size > 0 || this.pendingShells.size > 0) return
    // A background subagent or shell typically wakes the parent session within milliseconds to deliver its result.
    // Give the parent a brief grace window to start its resumed turn; resolve cleanly if it does not.
    this.clearSettleTimer()
    this.settleTimer = setTimeout(() => {
      if (!this.rootRunning && this.openChildren.size === 0 && this.pendingShells.size === 0) {
        this.finish({ stopReason: this.lastFinish })
      }
    }, BACKGROUND_RESUME_GRACE_MS)
  }

  apply(event: ServerEvent): void {
    if (this.settled) return
    const data = event.data ?? {}

    if (event.type === 'session.created') {
      const sid = typeof data.sessionID === 'string' ? data.sessionID : null
      const parentId = typeof data.parentID === 'string' ? data.parentID : null
      if (sid && parentId && this.isTrackedSession(parentId)) {
        const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : undefined
        this.trackChild(sid, title)
      }
      return
    }

    if (event.type === 'form.created') {
      const form = isRecord(data.form) ? data.form : null
      const formSid = typeof form?.sessionID === 'string' ? form.sessionID : null
      const formId = typeof form?.id === 'string' ? form.id : null
      if (formSid && formId && this.isTrackedSession(formSid)) {
        this.handlers.onForm(formSid, formId)
      }
      return
    }

    const sid = typeof data.sessionID === 'string' ? data.sessionID : null
    if (!sid || !this.isTrackedSession(sid)) return

    const isRoot = sid === this.sessionId

    switch (event.type) {
      case 'permission.asked': {
        if (typeof data.id === 'string') this.handlers.onPermission(sid, data.id)
        return
      }
      case 'session.execution.started': {
        this.clearSettleTimer()
        if (isRoot) {
          this.started = true
          this.rootRunning = true
          this.lastFinish = 'end_turn'
        }
        else {
          this.openChildren.add(sid)
        }
        return
      }
      case 'session.execution.succeeded': {
        if (isRoot) {
          this.rootRunning = false
          if (this.openChildren.size === 0 && this.pendingShells.size === 0) {
            this.finish({ stopReason: this.lastFinish })
          }
        }
        else {
          this.openChildren.delete(sid)
          this.maybeSettleAfterBackground()
        }
        return
      }
      case 'session.execution.interrupted': {
        if (isRoot) {
          this.rootRunning = false
          this.finish({ stopReason: 'cancelled' })
        }
        else {
          this.openChildren.delete(sid)
          this.maybeSettleAfterBackground()
        }
        return
      }
      case 'session.execution.failed': {
        if (isRoot) {
          this.rootRunning = false
          this.finish({ stopReason: this.lastFinish, error: formatError(data.error) })
        }
        else {
          this.openChildren.delete(sid)
          this.maybeSettleAfterBackground()
        }
        return
      }
      case 'session.step.started': {
        if (isRoot) this.lastFinish = 'end_turn'
        return
      }
      case 'session.step.ended': {
        if (isRoot) {
          this.lastFinish = finishToStopReason(data.finish)
          if (isRecord(data.tokens)) this.lastStepTokens = data.tokens as TokenCounts
          if (typeof data.cost === 'number') this.lastCost = data.cost
        }
        return
      }
      case 'session.usage.updated': {
        if (isRoot) {
          if (typeof data.cost === 'number') this.lastCost = data.cost
          if (isRecord(data.tokens)) this.lastStepTokens = data.tokens as TokenCounts
        }
        return
      }
      case 'session.text.delta': {
        if (!isRoot || typeof data.delta !== 'string' || !data.delta) return
        const msgId = typeof data.assistantMessageID === 'string' ? data.assistantMessageID : null
        if (msgId !== this.messageId || !this.messages.length) {
          this.messageId = msgId
          this.messages.push({ key: `message:${++this.messageCount}`, text: '' })
        }
        const message = this.messages.at(-1)!
        message.text += data.delta
        this.sink.item({ key: message.key, type: 'message', text: message.text })
        return
      }
      case 'session.text.ended': {
        if (!isRoot || typeof data.text !== 'string' || !data.text) return
        const msgId = typeof data.assistantMessageID === 'string' ? data.assistantMessageID : null
        if (msgId === this.messageId && this.messages.length) return
        this.messageId = msgId
        const message = { key: `message:${++this.messageCount}`, text: data.text }
        this.messages.push(message)
        this.sink.item({ key: message.key, type: 'message', text: message.text })
        return
      }
      case 'session.tool.input.started': {
        const id = typeof data.id === 'string' ? data.id : null
        if (!id) return
        const name = typeof data.name === 'string' ? data.name : 'tool'
        const key = `${sid}:${id}`
        const existing = this.tools.get(key)
        const next: ToolState = existing ?? { id, sessionId: sid, name, kind: toolKindFor(name), status: 'pending' }
        this.tools.set(key, next)
        this.emitTool(next)
        return
      }
      case 'session.tool.called': {
        const id = typeof data.id === 'string' ? data.id : null
        if (!id) return
        const key = `${sid}:${id}`
        const name = typeof data.name === 'string' ? data.name : this.tools.get(key)?.name ?? 'tool'
        const prev = this.tools.get(key) ?? { id, sessionId: sid, name, kind: toolKindFor(name), status: 'in_progress' as const }
        const input = isRecord(data.input) ? data.input : prev.input
        const title = isRecord(data.metadata) && typeof data.metadata.title === 'string' ? data.metadata.title : prev.title
        const next: ToolState = { ...prev, name, kind: toolKindFor(name), status: 'in_progress', input, title }
        next.locations = extractLocations(next, data.metadata)
        next.diff = extractToolDiff(next, data.metadata)
        this.tools.set(key, next)
        this.emitTool(next)
        return
      }
      case 'session.tool.progress': {
        const id = typeof data.id === 'string' ? data.id : null
        if (!id) return
        const key = `${sid}:${id}`
        const prev = this.tools.get(key)
        if (!prev) return
        const metadata = data.metadata
        if (prev.name === 'subagent' && isRecord(metadata) && typeof metadata.sessionID === 'string') {
          this.trackChild(metadata.sessionID, prev.title)
        }
        const title = isRecord(metadata) && typeof metadata.title === 'string' ? metadata.title : prev.title
        const next: ToolState = {
          ...prev,
          status: 'in_progress',
          title,
          output: extractToolText(data.content, metadata, undefined, prev.name) ?? prev.output,
        }
        next.locations = extractLocations(next, metadata)
        next.diff = extractToolDiff(next, metadata)
        this.tools.set(key, next)
        this.emitTool(next)
        return
      }
      case 'session.tool.success': {
        const id = typeof data.id === 'string' ? data.id : null
        if (!id) return
        const key = `${sid}:${id}`
        const prev = this.tools.get(key) ?? { id, sessionId: sid, name: 'tool', kind: 'other' as const, status: 'completed' as const }
        const metadata = data.metadata
        if (prev.name === 'subagent' && isRecord(metadata) && typeof metadata.sessionID === 'string' && metadata.status === 'running') {
          this.trackChild(metadata.sessionID, prev.title)
        }
        if (
          isRecord(metadata)
          && typeof metadata.shellID === 'string'
          && (metadata.status === 'running' || (prev.kind === 'execute' && metadata.exit === undefined && metadata.signal === undefined && metadata.timeout !== true))
        ) {
          this.pendingShells.add(metadata.shellID)
          this.clearSettleTimer()
        }
        const title = isRecord(metadata) && typeof metadata.title === 'string' ? metadata.title : prev.title
        const next: ToolState = {
          ...prev,
          status: 'completed',
          title,
          output: extractToolText(data.content, metadata, undefined, prev.name),
        }
        next.locations = extractLocations(next, metadata)
        next.diff = extractToolDiff(next, metadata)
        this.tools.set(key, next)
        this.emitTool(next)
        return
      }
      case 'session.tool.failed': {
        const id = typeof data.id === 'string' ? data.id : null
        if (!id) return
        const key = `${sid}:${id}`
        const prev = this.tools.get(key) ?? { id, sessionId: sid, name: 'tool', kind: 'other' as const, status: 'failed' as const }
        const metadata = data.metadata
        const title = isRecord(metadata) && typeof metadata.title === 'string' ? metadata.title : prev.title
        const next: ToolState = {
          ...prev,
          status: 'failed',
          title,
          output: extractToolText(data.content, metadata, data.error, prev.name),
        }
        next.locations = extractLocations(next, metadata)
        next.diff = extractToolDiff(next, metadata)
        this.tools.set(key, next)
        this.emitTool(next)
        return
      }
      case 'session.inbox.enqueued': {
        if (!isRoot || !isRecord(data.item)) return
        const item = data.item
        const inboxId = typeof item.id === 'string' ? item.id : null
        const payload = isRecord(item.payload) ? item.payload : null
        const meta = payload && isRecord(payload.metadata) ? payload.metadata : null
        if (item.type === 'synthetic' && inboxId && typeof meta?.shellID === 'string' && typeof meta?.jobID === 'string') {
          this.shellInbox.set(inboxId, meta.shellID)
          this.pendingShells.add(meta.shellID)
          this.clearSettleTimer()
        }
        return
      }
      case 'session.inbox.delivered':
      case 'session.inbox.cancelled': {
        if (!isRoot || typeof data.inboxID !== 'string') return
        const shellId = this.shellInbox.get(data.inboxID)
        if (!shellId) return
        this.shellInbox.delete(data.inboxID)
        this.pendingShells.delete(shellId)
        this.maybeSettleAfterBackground()
        return
      }
      default:
    }
  }

  private emitTool(tool: ToolState): void {
    const preview = isPreviewRequest(tool)
    const child = tool.sessionId !== this.sessionId ? this.children.get(tool.sessionId) : undefined
    const baseLabel = preview ? 'Asked for the preview' : toolLabel(tool)
    const text = !preview && child?.title ? `${child.title}: ${baseLabel}` : baseLabel
    this.sink.item({
      key: child ? `tool:${child.id}:${tool.id}` : `tool:${tool.id}`,
      type: 'tool',
      text,
      kind: preview ? 'preview' : tool.kind,
      status: tool.status,
      input: tool.input,
      output: tool.output ?? null,
      diff: tool.diff ?? null,
      locations: tool.locations ?? null,
    })
  }

  reply(): string {
    const last = [...this.messages].reverse().find(m => m.text.trim())
    return (last?.text ?? '').trim()
  }
}
