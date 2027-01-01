import {
  formatProviderError,
  isRecord,
  totalTokens,
  type OpencodeEvent,
  type StopReason,
  type TokenCounts,
  type ToolKind,
} from '#server/daemon/opencode-protocol'
import type { ItemStatus } from '#shared/utils/status'

const OUTPUT_CAP = 4 * 1024
const MCP_CALL_RE = /tools(?:\.([\w$]+)|\[(["'])(.+?)\2\])(?:\.([\w$]+)|\[(["'])(.+?)\5\])\s*\(/g

export interface TranscriptItem {
  key: string
  type: 'message' | 'tool' | 'usage' | 'notice' | 'divider' | 'steer'
  text: string
  kind?: ToolKind | 'preview' | 'subagent' | null
  status?: ItemStatus | null
  subagentId?: string | null
  parentSubagentId?: string | null
  /** In-memory label for logSink; stripped before persisting to agent_items. */
  subagentTitle?: string | null
  input?: unknown
  output?: string | null
  diff?: { path: string, oldText: string | null, newText: string } | null
  locations?: string[] | null
  cost?: number | null
  tokens?: { used: number, size: number } | null
}

export interface TurnOutcome {
  stopReason: StopReason
  error?: string
}

export type TurnEffect
  = | { type: 'item', item: TranscriptItem }
    | { type: 'replyPermission', sessionId: string, requestId: string }
    | { type: 'cancelForm', sessionId: string, formId: string }
    | { type: 'armBackgroundGrace' }
    | { type: 'clearBackgroundGrace' }
    | { type: 'finish', outcome: TurnOutcome }

interface ToolState {
  id: string
  sessionId: string
  name: string
  kind: ToolKind
  status: ItemStatus
  title?: string
  subagentId?: string
  input?: Record<string, unknown>
  output?: string | null
  diff?: TranscriptItem['diff']
  locations?: string[] | null
}

interface ChildSessionState {
  id: string
  title?: string
  agent?: string
  parentToolKey?: string
  /** True when the tool binding came from an explicit metadata.sessionID rather than a single-tool fallback. */
  authoritative?: boolean
  lastText?: string
}

export interface TurnState {
  readonly sessionId: string
  started: boolean
  rootRunning: boolean
  settled: boolean
  lastFinish: StopReason
  lastStepTokens: TokenCounts | null
  sessionCost: number | null
  stepCost: number | null
  messages: { key: string, text: string }[]
  messageId: string | null
  partStart: number
  messageCount: number
  compactionCount: number
  activeCompactionKey: string | null
  retryCount: number
  tools: Map<string, ToolState>
  children: Map<string, ChildSessionState>
  subagentToolByChild: Map<string, string>
  unattachedSubagentTools: string[]
  openChildren: Set<string>
}

export interface TurnEventContext {
  contextLimit: () => number
  now: number
}

export function createTurnState(sessionId: string, initialCost: number | null = null): TurnState {
  return {
    sessionId,
    started: false,
    rootRunning: false,
    settled: false,
    lastFinish: 'end_turn',
    lastStepTokens: null,
    sessionCost: initialCost,
    stepCost: null,
    messages: [],
    messageId: null,
    partStart: 0,
    messageCount: 0,
    compactionCount: 0,
    activeCompactionKey: null,
    retryCount: 0,
    tools: new Map(),
    children: new Map(),
    subagentToolByChild: new Map(),
    unattachedSubagentTools: [],
    openChildren: new Set(),
  }
}

export function turnReportedCost(state: TurnState): number | null {
  return state.sessionCost ?? state.stepCost
}

export function turnReply(state: TurnState): string {
  const last = [...state.messages].reverse().find(m => m.text.trim())
  return (last?.text ?? '').trim()
}

export function applyTurnEvent(state: TurnState, event: OpencodeEvent, ctx: TurnEventContext): TurnEffect[] {
  if (state.settled) return []
  const effects: TurnEffect[] = []

  if (event.type === 'server.connected' || event.type === 'server.heartbeat') return effects

  if (event.type === 'session.created') {
    const parentId = event.data.parentID
    if (parentId && isTrackedSession(state, parentId)) {
      const title = event.data.title?.trim() || undefined
      trackChild(state, event.data.sessionID, title, undefined, parentId === state.sessionId, effects)
    }
    return effects
  }

  if (event.type === 'experimental.job.updated') {
    const info = event.data.info
    if (info?.kind === 'subagent' && info.childSessionID && info.agent) {
      nameSubagent(state, info.childSessionID, info.agent, effects)
    }
    return effects
  }

  if (event.type === 'form.created') {
    const { id, sessionID } = event.data.form
    if (isTrackedSession(state, sessionID)) {
      effects.push({ type: 'cancelForm', sessionId: sessionID, formId: id })
    }
    return effects
  }

  const sid = event.data.sessionID
  if (!isTrackedSession(state, sid)) return effects
  const isRoot = sid === state.sessionId

  switch (event.type) {
    case 'permission.asked':
      effects.push({ type: 'replyPermission', sessionId: sid, requestId: event.data.id })
      return effects

    case 'session.execution.started':
      effects.push({ type: 'clearBackgroundGrace' })
      if (isRoot) {
        state.started = true
        state.rootRunning = true
        state.lastFinish = 'end_turn'
      }
      else {
        state.openChildren.add(sid)
      }
      return effects

    case 'session.execution.succeeded':
      if (isRoot) {
        state.rootRunning = false
        if (state.openChildren.size === 0) finishTurn(state, { stopReason: state.lastFinish }, effects)
      }
      else {
        state.openChildren.delete(sid)
        settleSubagentTool(state, sid, 'completed', undefined, effects)
        maybeArmBackgroundGrace(state, effects)
      }
      return effects

    case 'session.execution.interrupted':
      if (isRoot) {
        effects.push(...cancelTurn(state))
      }
      else {
        state.openChildren.delete(sid)
        settleSubagentTool(state, sid, 'failed', 'Interrupted', effects)
        maybeArmBackgroundGrace(state, effects)
      }
      return effects

    case 'session.execution.failed':
      if (isRoot) {
        state.rootRunning = false
        finishTurn(state, { stopReason: state.lastFinish, error: formatProviderError(event.data.error) }, effects)
      }
      else {
        state.openChildren.delete(sid)
        settleSubagentTool(state, sid, 'failed', formatProviderError(event.data.error), effects)
        maybeArmBackgroundGrace(state, effects)
      }
      return effects

    case 'session.step.started':
      if (isRoot) state.lastFinish = 'end_turn'
      return effects

    case 'session.step.ended':
      if (isRoot) {
        state.lastFinish = finishToStopReason(event.data.finish)
        if (event.data.tokens) state.lastStepTokens = event.data.tokens
        if (typeof event.data.cost === 'number') state.stepCost = (state.stepCost ?? 0) + event.data.cost
        const used = state.lastStepTokens ? totalTokens(state.lastStepTokens) : 0
        const size = ctx.contextLimit()
        if (used > 0 && size > 0) {
          effects.push({
            type: 'item',
            item: {
              key: 'usage',
              type: 'usage',
              text: '',
              tokens: { used, size },
              cost: turnReportedCost(state),
            },
          })
        }
      }
      return effects

    // Its tokens are the whole session's, summed over every step: no measure of the context window.
    case 'session.usage.updated':
      if (isRoot && typeof event.data.cost === 'number') state.sessionCost = event.data.cost
      return effects

    case 'session.compaction.started':
      if (!isRoot) return effects
      state.activeCompactionKey = `compaction:${++state.compactionCount}`
      effects.push({
        type: 'item',
        item: { key: state.activeCompactionKey, type: 'tool', kind: 'think', text: 'Compacting conversation', status: 'in_progress' },
      })
      return effects

    case 'session.compaction.ended': {
      if (!isRoot) return effects
      const key = state.activeCompactionKey ?? `compaction:${++state.compactionCount}`
      state.activeCompactionKey = null
      effects.push({
        type: 'item',
        item: {
          key,
          type: 'tool',
          kind: 'think',
          text: 'Compacted conversation',
          status: 'completed',
          output: event.data.text?.trim() ? capOutput(event.data.text.trim()) : null,
        },
      })
      return effects
    }

    case 'session.compaction.failed': {
      if (!isRoot) return effects
      const key = state.activeCompactionKey ?? `compaction:${++state.compactionCount}`
      state.activeCompactionKey = null
      effects.push({
        type: 'item',
        item: {
          key,
          type: 'tool',
          kind: 'think',
          text: 'Compacting conversation',
          status: 'failed',
          output: event.data.error != null ? capOutput(formatProviderError(event.data.error)) : null,
        },
      })
      return effects
    }

    case 'session.retry.scheduled': {
      if (!isRoot) return effects
      const attempt = event.data.attempt ?? null
      const at = event.data.at ?? null
      const now = event.created ?? ctx.now
      const waitSec = at !== null ? Math.max(1, Math.round((at - now) / 1000)) : null
      const reason = event.data.error != null ? formatProviderError(event.data.error) : null
      const parts = ['Retrying']
      if (waitSec !== null) parts.push(`in ${waitSec}s`)
      if (attempt !== null) parts.push(`(attempt ${attempt})`)
      const summary = reason ? `${parts.join(' ')}: ${reason}` : parts.join(' ')
      effects.push({ type: 'item', item: { key: `retry:${++state.retryCount}`, type: 'notice', text: summary } })
      return effects
    }

    case 'session.text.delta': {
      if (!isRoot || !event.data.delta) return effects
      const msgId = event.data.assistantMessageID ?? null
      if (msgId !== state.messageId || !state.messages.length) {
        state.messageId = msgId
        state.partStart = 0
        state.messages.push({ key: `message:${++state.messageCount}`, text: '' })
      }
      const message = state.messages.at(-1)!
      message.text += event.data.delta
      effects.push({ type: 'item', item: { key: message.key, type: 'message', text: message.text } })
      return effects
    }

    case 'session.text.ended': {
      if (!event.data.text) return effects
      if (!isRoot) {
        const child = state.children.get(sid)
        if (child) child.lastText = event.data.text.trim()
        return effects
      }
      const msgId = event.data.assistantMessageID ?? null
      if (msgId === state.messageId && state.messages.length) {
        const message = state.messages.at(-1)!
        // Repair any deltas missed during an SSE reconnect by replacing the current part suffix with its authoritative text.
        const repaired = message.text.slice(0, state.partStart) + event.data.text
        state.partStart = repaired.length
        if (repaired !== message.text) {
          message.text = repaired
          effects.push({ type: 'item', item: { key: message.key, type: 'message', text: repaired } })
        }
        return effects
      }
      state.messageId = msgId
      state.partStart = event.data.text.length
      const message = { key: `message:${++state.messageCount}`, text: event.data.text }
      state.messages.push(message)
      effects.push({ type: 'item', item: { key: message.key, type: 'message', text: message.text } })
      return effects
    }

    case 'session.tool.input.started': {
      const id = event.data.id
      const name = event.data.name ?? 'tool'
      const key = `${sid}:${id}`
      const next = state.tools.get(key) ?? { id, sessionId: sid, name, kind: toolKindFor(name), status: 'pending' as const }
      state.tools.set(key, next)
      emitTool(state, next, effects)
      return effects
    }

    case 'session.tool.called': {
      const id = event.data.id
      const key = `${sid}:${id}`
      const prev = state.tools.get(key)
      const name = event.data.name ?? prev?.name ?? 'tool'
      const base: ToolState = prev ?? { id, sessionId: sid, name, kind: toolKindFor(name), status: 'in_progress' }
      const input = event.data.input ? { ...base.input, ...event.data.input } : base.input
      const title = typeof event.data.metadata?.title === 'string' ? event.data.metadata.title : base.title
      const next: ToolState = { ...base, name, kind: toolKindFor(name), status: 'in_progress', input, title }
      next.locations = extractLocations(next, event.data.metadata)
      next.diff = extractToolDiff(next, event.data.metadata)
      state.tools.set(key, next)
      if (isRoot && name === 'subagent' && !state.unattachedSubagentTools.includes(key) && ![...state.subagentToolByChild.values()].includes(key)) {
        state.unattachedSubagentTools.push(key)
      }
      emitTool(state, next, effects)
      return effects
    }

    case 'session.tool.progress': {
      const key = `${sid}:${event.data.id}`
      const prev = state.tools.get(key)
      if (!prev) return effects
      const metadata = event.data.metadata
      if (prev.name === 'subagent' && typeof metadata?.sessionID === 'string') {
        trackChild(state, metadata.sessionID, prev.title, isRoot ? key : undefined, false, effects)
      }
      const title = typeof metadata?.title === 'string' ? metadata.title : prev.title
      const next: ToolState = {
        ...prev,
        status: 'in_progress',
        title,
        output: extractToolText(event.data.content, metadata, undefined, prev.name) ?? prev.output,
      }
      next.locations = extractLocations(next, metadata)
      next.diff = extractToolDiff(next, metadata)
      state.tools.set(key, next)
      emitTool(state, next, effects)
      return effects
    }

    case 'session.tool.success': {
      const id = event.data.id
      const key = `${sid}:${id}`
      const prev = state.tools.get(key) ?? { id, sessionId: sid, name: 'tool', kind: 'other' as const, status: 'completed' as const }
      const metadata = event.data.metadata
      const stillRunningSubagent = prev.name === 'subagent' && metadata?.status === 'running'
      if (prev.name === 'subagent') {
        const childId = typeof metadata?.sessionID === 'string' ? metadata.sessionID : prev.subagentId
        if (typeof metadata?.sessionID === 'string') {
          trackChild(state, metadata.sessionID, prev.title, isRoot ? key : undefined, false, effects, stillRunningSubagent)
        }
        if (!stillRunningSubagent && childId) state.openChildren.delete(childId)
      }
      const title = typeof metadata?.title === 'string' ? metadata.title : prev.title
      const next: ToolState = {
        ...prev,
        status: stillRunningSubagent ? 'in_progress' : 'completed',
        title,
        // A background subagent answers only with opencode's instructions to the model; its result comes when it settles.
        output: stillRunningSubagent ? prev.output : extractToolText(event.data.content, metadata, undefined, prev.name),
      }
      next.locations = extractLocations(next, metadata)
      next.diff = extractToolDiff(next, metadata)
      state.tools.set(key, next)
      emitTool(state, next, effects)
      return effects
    }

    case 'session.tool.failed': {
      const id = event.data.id
      const key = `${sid}:${id}`
      const prev = state.tools.get(key) ?? { id, sessionId: sid, name: 'tool', kind: 'other' as const, status: 'failed' as const }
      const metadata = event.data.metadata
      if (prev.name === 'subagent') {
        const failedChildId = typeof metadata?.sessionID === 'string' ? metadata.sessionID : prev.subagentId
        if (failedChildId) state.openChildren.delete(failedChildId)
      }
      const title = typeof metadata?.title === 'string' ? metadata.title : prev.title
      const next: ToolState = {
        ...prev,
        status: 'failed',
        title,
        output: extractToolText(event.data.content, metadata, event.data.error, prev.name),
      }
      next.locations = extractLocations(next, metadata)
      next.diff = extractToolDiff(next, metadata)
      state.tools.set(key, next)
      emitTool(state, next, effects)
      return effects
    }
  }
}

export function applyRecoveredReply(state: TurnState, msgId: string | null, text: string): TurnEffect[] {
  if (state.settled || !text) return []
  if (msgId && msgId === state.messageId && state.messages.length) {
    const current = state.messages.at(-1)!
    if (text.length > current.text.length) {
      current.text = text
      state.partStart = text.length
      return [{ type: 'item', item: { key: current.key, type: 'message', text } }]
    }
    return []
  }
  if (state.messages.some(m => m.text.trim() === text)) return []
  state.messageId = msgId
  state.partStart = text.length
  const message = { key: `message:${++state.messageCount}`, text }
  state.messages.push(message)
  return [{ type: 'item', item: { key: message.key, type: 'message', text } }]
}

export function settleRecoveredTurn(state: TurnState): TurnEffect[] {
  state.rootRunning = false
  if (state.settled || state.openChildren.size > 0) return []
  const effects: TurnEffect[] = []
  finishTurn(state, { stopReason: state.lastFinish }, effects)
  return effects
}

export function settleBackgroundGrace(state: TurnState): TurnEffect[] {
  if (state.settled || state.rootRunning || state.openChildren.size > 0) return []
  const effects: TurnEffect[] = []
  finishTurn(state, { stopReason: state.lastFinish }, effects)
  return effects
}

export function cancelTurn(state: TurnState): TurnEffect[] {
  if (state.settled) return []
  const effects: TurnEffect[] = []
  for (const [key, tool] of state.tools) {
    if (tool.status !== 'pending' && tool.status !== 'in_progress') continue
    const next: ToolState = { ...tool, status: 'failed', output: tool.output ?? 'Interrupted' }
    state.tools.set(key, next)
    emitTool(state, next, effects)
  }
  if (state.activeCompactionKey) {
    effects.push({
      type: 'item',
      item: { key: state.activeCompactionKey, type: 'tool', kind: 'think', text: 'Compacting conversation', status: 'failed' },
    })
    state.activeCompactionKey = null
  }
  state.rootRunning = false
  finishTurn(state, { stopReason: 'cancelled' }, effects)
  return effects
}

function isTrackedSession(state: TurnState, sid: string): boolean {
  return sid === state.sessionId || state.children.has(sid)
}

function finishTurn(state: TurnState, outcome: TurnOutcome, effects: TurnEffect[]): void {
  if (state.settled) return
  state.settled = true
  effects.push({ type: 'clearBackgroundGrace' }, { type: 'finish', outcome })
}

function maybeArmBackgroundGrace(state: TurnState, effects: TurnEffect[]): void {
  if (state.settled || state.rootRunning || state.openChildren.size > 0) return
  effects.push({ type: 'armBackgroundGrace' })
}

function trackChild(
  state: TurnState,
  childId: string,
  title: string | undefined,
  parentToolKey: string | undefined,
  direct: boolean,
  effects: TurnEffect[],
  running = true,
): void {
  const existing = state.children.get(childId)
  if (existing) {
    if (!existing.title && title) existing.title = title
    // An authoritative metadata.sessionID always wins over an earlier provisional or missing link.
    if (parentToolKey && (existing.parentToolKey !== parentToolKey || !existing.authoritative)) {
      attachChildToTool(state, childId, parentToolKey, true, effects)
    }
    return
  }
  state.children.set(childId, { id: childId, title })
  if (running) {
    state.openChildren.add(childId)
    effects.push({ type: 'clearBackgroundGrace' })
  }
  if (parentToolKey) {
    attachChildToTool(state, childId, parentToolKey, true, effects)
    return
  }
  // Never guess with FIFO when multiple subagent tools are open: wait for metadata.sessionID to bind each one.
  if (state.unattachedSubagentTools.length === 1) {
    attachChildToTool(state, childId, state.unattachedSubagentTools[0]!, false, effects)
    return
  }
  if (direct && state.unattachedSubagentTools.length === 0) {
    attachChildToTool(state, childId, createCommandSubagentTool(state, childId, title), true, effects)
  }
}

// A command that runs as a subtask starts its subagent without a subagent tool call, so the card has no call to hang on.
function createCommandSubagentTool(state: TurnState, childId: string, title?: string): string {
  const key = `${state.sessionId}:${childId}`
  state.tools.set(key, { id: childId, sessionId: state.sessionId, name: 'subagent', kind: toolKindFor('subagent'), status: 'in_progress', title, subagentId: childId, input: {} })
  return key
}

function attachChildToTool(
  state: TurnState,
  childId: string,
  toolKey: string,
  authoritative: boolean,
  effects: TurnEffect[],
): void {
  const child = state.children.get(childId)
  if (!child) return
  if (child.parentToolKey && child.parentToolKey !== toolKey) {
    const previous = state.tools.get(child.parentToolKey)
    if (previous && previous.subagentId === childId) {
      previous.subagentId = undefined
      if (!state.unattachedSubagentTools.includes(child.parentToolKey)) {
        state.unattachedSubagentTools.push(child.parentToolKey)
      }
      emitTool(state, previous, effects)
    }
  }
  // If another child was provisionally sitting on this toolKey, detach it before binding the authoritative owner.
  if (authoritative) {
    for (const [otherId, otherKey] of state.subagentToolByChild) {
      if (otherId !== childId && otherKey === toolKey) {
        const other = state.children.get(otherId)
        if (other) {
          other.parentToolKey = undefined
          other.authoritative = false
        }
        state.subagentToolByChild.delete(otherId)
      }
    }
  }
  child.parentToolKey = toolKey
  child.authoritative = authoritative
  state.subagentToolByChild.set(childId, toolKey)
  const idx = state.unattachedSubagentTools.indexOf(toolKey)
  if (idx !== -1) state.unattachedSubagentTools.splice(idx, 1)
  const tool = state.tools.get(toolKey)
  if (tool) {
    tool.subagentId = childId
    if (!tool.title && child.title) tool.title = child.title
    if (child.agent && typeof tool.input?.agent !== 'string') {
      tool.input = { ...tool.input, agent: child.agent }
    }
    emitTool(state, tool, effects)
  }
}

function nameSubagent(state: TurnState, childId: string, agent: string, effects: TurnEffect[]): void {
  const child = state.children.get(childId)
  if (child && !child.agent) child.agent = agent
  const toolKey = state.subagentToolByChild.get(childId)
  const tool = toolKey ? state.tools.get(toolKey) : undefined
  if (!tool || typeof tool.input?.agent === 'string') return
  tool.input = { ...tool.input, agent }
  emitTool(state, tool, effects)
}

function settleSubagentTool(
  state: TurnState,
  childId: string,
  status: 'completed' | 'failed',
  error: string | undefined,
  effects: TurnEffect[],
): void {
  let toolKey = state.subagentToolByChild.get(childId)
  if (!toolKey && state.unattachedSubagentTools.length === 1) {
    attachChildToTool(state, childId, state.unattachedSubagentTools[0]!, false, effects)
    toolKey = state.subagentToolByChild.get(childId)
  }
  if (!toolKey) return
  const tool = state.tools.get(toolKey)
  if (!tool) return
  const result = state.children.get(childId)?.lastText
  const next: ToolState = {
    ...tool,
    status,
    output: error ? capOutput(error) : result ? capOutput(result) : tool.output,
  }
  state.tools.set(toolKey, next)
  emitTool(state, next, effects)
}

function emitTool(state: TurnState, tool: ToolState, effects: TurnEffect[]): void {
  const preview = isPreviewRequest(tool)
  const isSubagent = tool.sessionId === state.sessionId && tool.name === 'subagent'
  const child = tool.sessionId !== state.sessionId ? state.children.get(tool.sessionId) : undefined
  const text = preview ? 'Asked for the preview' : toolLabel(tool)
  effects.push({
    type: 'item',
    item: {
      key: child ? `tool:${child.id}:${tool.id}` : `tool:${tool.id}`,
      type: 'tool',
      text,
      kind: preview ? 'preview' : isSubagent ? 'subagent' : tool.kind,
      status: tool.status,
      subagentId: isSubagent ? (tool.subagentId ?? null) : null,
      parentSubagentId: child ? child.id : null,
      subagentTitle: !preview && child?.title ? child.title : null,
      input: tool.input,
      output: tool.output ?? null,
      diff: tool.diff ?? null,
      locations: tool.locations ?? null,
    },
  })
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
    if (tool.name === 'skill' && typeof input.id === 'string' && input.id.trim()) return `skill ${input.id.trim()}`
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
  if (fallbackError != null) return capOutput(formatProviderError(fallbackError))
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

function finishToStopReason(finish: unknown): StopReason {
  if (finish === 'content-filter') return 'refusal'
  if (finish === 'length') return 'max_tokens'
  return 'end_turn'
}
