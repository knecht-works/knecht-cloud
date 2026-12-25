import type { OpencodeServerHandle } from '#server/daemon/opencode-server'
import {
  ContextUsageResponseSchema,
  extractMessageText,
  formatModelRef,
  isRecord,
  MessageListResponseSchema,
  parseModelRef,
  parseOpencodeEvent,
  SessionEnvelopeSchema,
  totalTokens,
  type ModelRef,
  type StopReason,
  type TokenCounts,
} from '#server/daemon/opencode-protocol'
import {
  applyRecoveredReply,
  applyTurnEvent,
  cancelTurn,
  createTurnState,
  settleBackgroundGrace,
  settleRecoveredTurn,
  turnReply,
  turnReportedCost,
  type TranscriptItem,
  type TurnEffect,
  type TurnOutcome,
  type TurnState,
} from '#server/daemon/opencode-turn'

export type { StopReason, ToolCallStatus, ToolKind } from '#server/daemon/opencode-protocol'
export type { TranscriptItem } from '#server/daemon/opencode-turn'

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
  readonly reusedServer: boolean
  prompt: (text: string, opts?: AgentPromptOptions) => Promise<AgentTurn>
  /** Inject a message into an actively running turn via opencode's steer delivery. */
  steer: (text: string, requestedBy?: string | null) => Promise<void>
  close: () => Promise<void>
}

// Receives every item again whenever it changes (a message grows, a tool call finishes).
export interface TranscriptSink {
  item: (item: TranscriptItem) => void
  end: () => void
}

export interface OpenAgentOptions {
  cwd: string
  sink: TranscriptSink
  signal: AbortSignal
  /** Resume this agent session; falls back to a new one when the agent no longer knows it. */
  sessionId?: string | null
  /** Provider-qualified model the turn must run on; a resumed session otherwise keeps its last one. */
  model?: string | null
  server: OpencodeServerHandle
}

const CANCEL_GRACE_MS = 10_000
const BACKGROUND_RESUME_GRACE_MS = 3_000
const SILENT_STREAM_MS = 60_000
const ACTIVE_CHECK_ATTEMPTS = 3
const ACTIVE_CHECK_RETRY_MS = 1_000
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
  subagent: 'agent',
}

// One opencode serve session; HTTP commands drive turns and SSE streams the transcript through the pure Turn reducer.
export async function openAgent(opts: OpenAgentOptions): Promise<AgentSession> {
  const { sink, server } = opts
  let activeTurn: RunningTurn | null = null
  let serverUnhealthy = false

  const close = async () => {
    server.setEventListener(null)
    if (serverUnhealthy) {
      await server.destroy()
      server.release()
    }
    else {
      server.release()
    }
  }

  let sessionId: string
  let loaded = false
  let activeModel: ModelRef | null = null
  let initialCost: number | null = null

  const request = server.request
  const untilExit = server.untilExit
  const interrupt = () => void request('POST', `/api/session/${encodeURIComponent(sessionId)}/interrupt`).catch(() => {})

  try {
    await untilExit(server.ensureEvents())
    server.setEventListener({
      onEvent: (raw) => {
        activeTurn?.touch()
        const event = parseOpencodeEvent(raw)
        if (!event || event.type === 'server.heartbeat') return
        activeTurn?.apply(event)
        if (!opts.signal.aborted) return
        // opencode ignores an interrupt while the agent is idle: one that starts after the stop needs its own.
        if (event.type === 'session.execution.started') interrupt()
        activeTurn?.cancelSubagents()
      },
      onReconnect: () => {
        if (activeTurn) void recoverAfterReconnect(server, sessionId, activeTurn)
      },
      onDisconnect: (err) => {
        serverUnhealthy = true
        activeTurn?.fail(err, true)
      },
    })

    const requestedModel = opts.model ? parseModelRef(opts.model) : null
    if (opts.sessionId) {
      try {
        const resumed = SessionEnvelopeSchema.parse(await untilExit(request('GET', `/api/session/${encodeURIComponent(opts.sessionId)}`)))
        sessionId = opts.sessionId
        loaded = true
        activeModel = resumed.data.model ?? null
        if (typeof resumed.data.cost === 'number') initialCost = resumed.data.cost
      }
      catch (e) {
        sink.item(notice(`Could not resume the agent session, starting a new one: ${(e as Error).message}`))
      }
    }
    if (!loaded) {
      const created = SessionEnvelopeSchema.parse(await untilExit(request('POST', '/api/session', {
        location: { directory: opts.cwd },
        ...(requestedModel ? { model: requestedModel } : {}),
      })))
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
    serverUnhealthy = true
    await close()
    throw e
  }

  const fetchUsage = async (sid: string, stepTokens: TokenCounts | null, stepCost: number | null): Promise<void> => {
    const encoded = encodeURIComponent(sid)
    let used = 0
    let size = 0
    let cost: number | null = stepCost
    try {
      const parsed = ContextUsageResponseSchema.safeParse(await request('GET', `/api/experimental/session/${encoded}/context/usage`))
      const window = parsed.success ? parsed.data.data?.window : undefined
      if (typeof window?.measured === 'number') used = window.measured
      if (typeof window?.limit === 'number') size = window.limit
    }
    catch {
      // Older opencode builds lack the experimental context/usage endpoint; fall back to step tokens below.
    }
    try {
      const parsed = SessionEnvelopeSchema.safeParse(await request('GET', `/api/session/${encoded}`))
      if (parsed.success) {
        if (typeof parsed.data.data.cost === 'number') {
          cost = parsed.data.data.cost
          initialCost = parsed.data.data.cost
        }
        if (parsed.data.data.model) activeModel = parsed.data.data.model
      }
    }
    catch {
      // Non-fatal: keep step cost.
    }
    if (!used && stepTokens) used = totalTokens(stepTokens)
    if (used && !size && activeModel) {
      await server.loadModelLimits()
      size = server.modelLimits.get(formatModelRef(activeModel) ?? '') ?? 0
    }
    if (used > 0 || (cost !== null && cost > 0)) {
      sink.item({ key: 'usage', type: 'usage', text: '', tokens: { used, size }, cost })
    }
  }

  return {
    sessionId: sessionId!,
    loaded,
    reusedServer: server.reused,
    async steer(text, requestedBy) {
      const trimmed = text.trim()
      if (!trimmed) return
      if (!activeTurn?.running) throw new Error('No turn is running')
      await request('POST', `/api/session/${encodeURIComponent(sessionId)}/prompt`, {
        text: trimmed,
        delivery: 'steer',
      })
      sink.item({
        key: `steer:${++steerCounter}`,
        type: 'steer',
        text: trimmed,
        ...(requestedBy ? { input: { requestedBy } } : {}),
      })
    },
    async prompt(text, promptOpts) {
      const encoded = encodeURIComponent(sessionId)
      const beforeMessageId = await latestMessageId(server, encoded)
      const runner = new RunningTurn(sessionId, beforeMessageId, initialCost, sink, server, () => {
        const limit = server.modelLimits.get(formatModelRef(activeModel) ?? '') ?? 0
        if (!limit) void server.loadModelLimits()
        return limit
      }, () => {
        serverUnhealthy = true
      })
      activeTurn = runner
      const onAbort = () => {
        interrupt()
        runner.cancelSubagents()
      }
      opts.signal.addEventListener('abort', onAbort, { once: true })
      const cancelWatch = killAfterCancel(opts.signal, server)
      try {
        if (opts.signal.aborted) throw new Error('Cancelled')
        runner.touch()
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
          if (!runner.state.started) {
            runner.fail(err instanceof Error ? err : new Error(String(err)))
          }
        })
        const outcome = await untilExit(Promise.race([runner.done, cancelWatch.promise]))
        // Subagents outlive a stopped or failed turn and wake its agent with their result; only the server's end stops them.
        if (runner.state.openChildren.size) serverUnhealthy = true
        if (outcome.stopReason !== 'cancelled' && !opts.signal.aborted && !outcome.error) {
          await fetchUsage(sessionId, runner.state.lastStepTokens, turnReportedCost(runner.state))
        }
        sink.end()
        if (outcome.stopReason === 'cancelled' || opts.signal.aborted) throw new Error('Cancelled')
        if (outcome.error) throw new Error(outcome.error)
        // opencode reports a provider content filter (Anthropic's refusal) as finish="content-filter".
        if (outcome.stopReason === 'refusal') throw new AgentTurnBlocked('the provider\'s content filter blocked the response. The trigger usually sits in the conversation, so try another model or a fresh conversation')
        const reply = turnReply(runner.state)
        if (!reply && outcome.stopReason === 'max_tokens') throw new AgentTurnBlocked('the response hit the model\'s output limit before it produced any text')
        return { text: reply, stopReason: outcome.stopReason }
      }
      finally {
        cancelWatch.cleanup()
        opts.signal.removeEventListener('abort', onAbort)
        runner.dispose()
        activeTurn = null
      }
    },
    close,
  }
}

// Thin imperative shell around the pure TurnState reducer: owns only timers, HTTP side effects, and the completion promise.
class RunningTurn {
  readonly state: TurnState
  readonly done: Promise<TurnOutcome>
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private silenceTimer: ReturnType<typeof setTimeout> | undefined
  private resolveDone!: (outcome: TurnOutcome) => void
  private rejectDone!: (err: Error) => void

  constructor(
    sessionId: string,
    readonly beforeMessageId: string | null,
    initialCost: number | null,
    private readonly sink: TranscriptSink,
    private readonly server: OpencodeServerHandle,
    private readonly contextLimit: () => number,
    private readonly onUnhealthy: () => void,
  ) {
    this.state = createTurnState(sessionId, initialCost)
    this.done = new Promise<TurnOutcome>((resolve, reject) => {
      this.resolveDone = resolve
      this.rejectDone = reject
    })
  }

  get running(): boolean {
    return !this.state.settled
  }

  // Heartbeats arrive every 10-15s; longer silence means the SSE connection or server wedged.
  touch(): void {
    if (this.state.settled) return
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    this.silenceTimer = setTimeout(() => {
      void this.server.request('POST', `/api/session/${encodeURIComponent(this.state.sessionId)}/interrupt`).catch(() => {})
      this.fail(new Error('The opencode server stopped sending events'), true)
    }, SILENT_STREAM_MS)
  }

  apply(event: Parameters<typeof applyTurnEvent>[1]): void {
    this.runEffects(applyTurnEvent(this.state, event, { contextLimit: this.contextLimit, now: Date.now() }))
  }

  recover(msgId: string | null, text: string): void {
    this.runEffects(applyRecoveredReply(this.state, msgId, text))
  }

  settleRecovered(): void {
    this.runEffects(settleRecoveredTurn(this.state))
  }

  // An idle main agent never answers the interrupt, so a cancel must not wait for it while subagents work.
  cancelSubagents(): void {
    if (this.state.openChildren.size) this.runEffects(cancelTurn(this.state))
  }

  fail(err: Error, unhealthy = false): void {
    if (unhealthy) this.onUnhealthy()
    if (this.state.settled) return
    this.state.settled = true
    this.dispose()
    this.rejectDone(err)
  }

  dispose(): void {
    if (this.settleTimer) {
      clearTimeout(this.settleTimer)
      this.settleTimer = undefined
    }
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer)
      this.silenceTimer = undefined
    }
  }

  private runEffects(effects: TurnEffect[]): void {
    for (const effect of effects) {
      switch (effect.type) {
        case 'item':
          this.sink.item(effect.item)
          break
        case 'replyPermission':
          void this.server.request('POST', `/api/session/${encodeURIComponent(effect.sessionId)}/permission/${encodeURIComponent(effect.requestId)}/reply`, {
            decision: 'always',
          }).catch(() => {})
          break
        case 'cancelForm':
          void this.server.request('DELETE', `/api/session/${encodeURIComponent(effect.sessionId)}/form/${encodeURIComponent(effect.formId)}?message=${encodeURIComponent(UNATTENDED_FORM_MESSAGE)}`).catch(() => {})
          break
        case 'clearBackgroundGrace':
          if (this.settleTimer) {
            clearTimeout(this.settleTimer)
            this.settleTimer = undefined
          }
          break
        case 'armBackgroundGrace':
          if (this.settleTimer) clearTimeout(this.settleTimer)
          this.settleTimer = setTimeout(() => {
            this.settleTimer = undefined
            void this.checkAndSettleBackgroundGrace()
          }, BACKGROUND_RESUME_GRACE_MS)
          break
        case 'finish':
          this.dispose()
          this.resolveDone(effect.outcome)
          break
      }
    }
  }

  private async checkAndSettleBackgroundGrace(): Promise<void> {
    if (this.state.settled || this.state.rootRunning || this.state.openChildren.size > 0) return
    try {
      if (await isSessionActive(this.server, this.state.sessionId)) {
        // Parent execution is already active under load; keep waiting rather than cutting off its reply.
        if (!this.state.settled && !this.state.rootRunning && this.state.openChildren.size === 0) {
          this.runEffects([{ type: 'armBackgroundGrace' }])
        }
        return
      }
    }
    catch {
      // Fall through to settle rather than hanging forever if the status check fails.
    }
    this.runEffects(settleBackgroundGrace(this.state))
  }
}

async function isSessionActive(server: OpencodeServerHandle, sessionId: string): Promise<boolean> {
  const res = await server.request<Record<string, unknown>>('GET', '/api/session/active')
  const activeMap = isRecord(res?.data) ? res.data : res
  return isRecord(activeMap) && sessionId in activeMap
}

async function latestMessageId(server: OpencodeServerHandle, encodedSessionId: string): Promise<string | null> {
  try {
    const parsed = MessageListResponseSchema.safeParse(await server.request('GET', `/api/session/${encodedSessionId}/message?order=desc&limit=1`))
    return parsed.success ? (parsed.data.data?.[0]?.id ?? null) : null
  }
  catch {
    return null
  }
}

async function recoverAfterReconnect(server: OpencodeServerHandle, sessionId: string, turn: RunningTurn): Promise<void> {
  let active: boolean | null = null
  for (let attempt = 0; attempt < ACTIVE_CHECK_ATTEMPTS && active === null; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, ACTIVE_CHECK_RETRY_MS))
    try {
      active = await isSessionActive(server, sessionId)
    }
    catch {
      // Retried below.
    }
  }
  if (active === null) {
    void server.request('POST', `/api/session/${encodeURIComponent(sessionId)}/interrupt`).catch(() => {})
    turn.fail(new Error('Lost track of the agent after its event stream reconnected'), true)
    return
  }
  if (active) return
  try {
    const parsed = MessageListResponseSchema.safeParse(await server.request('GET', `/api/session/${encodeURIComponent(sessionId)}/message?order=desc&limit=10`))
    if (parsed.success) {
      // Stop at the message recorded before this turn started so an earlier turn's reply is never misattributed.
      for (const message of parsed.data.data ?? []) {
        if (turn.beforeMessageId && message.id === turn.beforeMessageId) break
        if (message.type !== 'assistant') continue
        const text = extractMessageText(message)
        if (text) {
          turn.recover(message.id ?? null, text)
          break
        }
      }
    }
    turn.settleRecovered()
  }
  catch {
    // The session is already idle, so no further execution events will arrive; settle with what we have or fail.
    if (turnReply(turn.state)) turn.settleRecovered()
    else turn.fail(new Error('Lost track of the agent after its event stream reconnected'), true)
  }
}

let noticeCounter = 0
let steerCounter = 0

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
          const prefix = item.subagentTitle ? `${item.subagentTitle}: ` : ''
          line(`${item.status === 'failed' ? 'failed ' : ''}${KIND_LABEL[item.kind ?? 'other']}: ${prefix}${item.text}`)
          return
        }
        case 'notice':
          line(item.text)
          return
        case 'steer':
          line(`Steered: ${item.text}`)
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

// A cancel the agent never answers must not hang the run forever.
function killAfterCancel(signal: AbortSignal, target: { kill: () => void }): { promise: Promise<never>, cleanup: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const promise = new Promise<never>((_, reject) => {
    const arm = () => {
      timer = setTimeout(() => {
        target.kill()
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
