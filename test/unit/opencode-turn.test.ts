import { describe, expect, it } from 'vitest'
import { parseOpencodeEvent } from '#server/daemon/opencode-protocol'
import {
  applyRecoveredReply,
  applyTurnEvent,
  createTurnState,
  settleBackgroundGrace,
  settleRecoveredTurn,
  turnReply,
  turnReportedCost,
  type TranscriptItem,
  type TurnEffect,
  type TurnOutcome,
} from '#server/daemon/opencode-turn'

function replay(
  sessionId: string,
  frames: unknown[],
  opts: { initialCost?: number | null, contextLimit?: number, now?: number } = {},
) {
  const state = createTurnState(sessionId, opts.initialCost ?? null)
  const items = new Map<string, TranscriptItem>()
  const effects: TurnEffect[] = []
  let finished: TurnOutcome | null = null

  const run = (list: TurnEffect[]) => {
    for (const effect of list) {
      effects.push(effect)
      if (effect.type === 'item') items.set(effect.item.key, effect.item)
      if (effect.type === 'finish') finished = effect.outcome
    }
  }

  for (const raw of frames) {
    const event = parseOpencodeEvent(raw)
    if (!event) continue
    run(applyTurnEvent(state, event, { contextLimit: () => opts.contextLimit ?? 200_000, now: opts.now ?? 1_700_000_000_000 }))
  }

  return {
    state,
    items,
    effects,
    get finished() {
      return finished
    },
    run,
  }
}

describe('opencode SSE replay fixtures', () => {
  it('leaves nothing in progress when the agent is interrupted', () => {
    const { items, finished } = replay('ses_root', [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 't1', name: 'shell', input: { command: 'sleep 600' } } },
      { type: 'session.compaction.started', data: { sessionID: 'ses_root' } },
      { type: 'session.execution.interrupted', data: { sessionID: 'ses_root' } },
    ])
    expect(finished).toEqual({ stopReason: 'cancelled' })
    expect([...items.values()].map(i => 'status' in i && i.status)).toEqual(['failed', 'failed'])
  })

  it('replays a background subagent: links child tools, waits for child completion, then settles on parent wake', () => {
    const frames = [
      { type: 'server.connected', data: {} },
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.step.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.input.started', data: { sessionID: 'ses_root', id: 'tc_sub', name: 'subagent' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 'tc_sub', name: 'subagent', input: { description: 'Review diff', agent: 'reviewer' } } },
      { type: 'session.created', data: { sessionID: 'ses_child', parentID: 'ses_root', title: 'Reviewer' } },
      { type: 'session.tool.success', data: { sessionID: 'ses_root', id: 'tc_sub', content: [{ type: 'text', text: 'Started background agent.' }], metadata: { sessionID: 'ses_child', status: 'running' } } },
      { type: 'session.step.ended', data: { sessionID: 'ses_root', finish: 'stop', tokens: { input: 800, output: 100 }, cost: 0.01 } },
      // Parent Turn 1 ends while child is still running: must NOT settle yet.
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
      { type: 'session.execution.started', data: { sessionID: 'ses_child' } },
      { type: 'permission.asked', data: { sessionID: 'ses_child', id: 'perm_1' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_child', id: 'tc_diff', name: 'shell', input: { command: 'git diff' } } },
      { type: 'session.tool.success', data: { sessionID: 'ses_child', id: 'tc_diff', content: [{ type: 'text', text: 'diff --git a/a b/a' }] } },
      { type: 'session.text.ended', data: { sessionID: 'ses_child', assistantMessageID: 'cm1', text: 'LGTM, no bugs.' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_child' } },
      // Parent wakes up to deliver the final synthesis.
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.text.delta', data: { sessionID: 'ses_root', assistantMessageID: 'rm2', delta: 'Review done: LGTM.' } },
      { type: 'session.step.ended', data: { sessionID: 'ses_root', finish: 'stop', tokens: { input: 1200, output: 150 }, cost: 0.02 } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ]

    const { state, items, effects, finished } = replay('ses_root', frames)
    expect(finished).toEqual({ stopReason: 'end_turn' })
    expect(turnReply(state)).toBe('Review done: LGTM.')
    expect(effects).toContainEqual({ type: 'replyPermission', sessionId: 'ses_child', requestId: 'perm_1' })
    expect(effects).toContainEqual({ type: 'armBackgroundGrace' })

    const subagentCard = items.get('tool:tc_sub')
    const childTool = items.get('tool:ses_child:tc_diff')
    expect(subagentCard).toMatchObject({
      kind: 'subagent',
      status: 'completed',
      text: 'Reviewer',
      output: 'LGTM, no bugs.',
      subagentId: 'ses_child',
      parentSubagentId: null,
      input: { description: 'Review diff', agent: 'reviewer' },
    })
    expect(childTool).toMatchObject({
      kind: 'execute',
      status: 'completed',
      text: 'git diff',
      subagentId: null,
      parentSubagentId: 'ses_child',
      subagentTitle: 'Reviewer',
      input: { command: 'git diff' },
    })
  })

  it('binds parallel subagents accurately via metadata.sessionID even when session.created arrives out of order', () => {
    const frames = [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 'tc_a', name: 'subagent', input: { description: 'Audit A', agent: 'alpha' } } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 'tc_b', name: 'subagent', input: { description: 'Audit B', agent: 'beta' } } },
      // B's child session is created before A's: must NOT guess tc_a via FIFO.
      { type: 'session.created', data: { sessionID: 'ses_b', parentID: 'ses_root', title: 'Beta' } },
      { type: 'session.created', data: { sessionID: 'ses_a', parentID: 'ses_root', title: 'Alpha' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_b', id: 'tb1', name: 'shell', input: { command: 'npm run lint' } } },
      { type: 'session.tool.progress', data: { sessionID: 'ses_root', id: 'tc_b', metadata: { sessionID: 'ses_b' } } },
      { type: 'session.tool.progress', data: { sessionID: 'ses_root', id: 'tc_a', metadata: { sessionID: 'ses_a' } } },
      { type: 'session.tool.called', data: { sessionID: 'ses_a', id: 'ta1', name: 'shell', input: { command: 'npm test' } } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_a' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ]

    const { items } = replay('ses_root', frames)
    expect(items.get('tool:tc_a')).toMatchObject({ subagentId: 'ses_a', input: { description: 'Audit A', agent: 'alpha' } })
    expect(items.get('tool:tc_b')).toMatchObject({ subagentId: 'ses_b', input: { description: 'Audit B', agent: 'beta' } })
    expect(items.get('tool:ses_a:ta1')).toMatchObject({ parentSubagentId: 'ses_a', text: 'npm test', input: { command: 'npm test' } })
    expect(items.get('tool:ses_b:tb1')).toMatchObject({ parentSubagentId: 'ses_b', text: 'npm run lint', input: { command: 'npm run lint' } })
  })

  it('replays a subtask /command without a parent subagent tool call and settles via background grace when parent stays idle', () => {
    const frames = [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.created', data: { sessionID: 'ses_subtask', parentID: 'ses_root', title: 'Audit the changes' } },
      { type: 'experimental.job.updated', data: { info: { kind: 'subagent', childSessionID: 'ses_subtask', agent: 'reviewer' } } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
      { type: 'session.execution.started', data: { sessionID: 'ses_subtask' } },
      { type: 'form.created', data: { form: { id: 'form_1', sessionID: 'ses_subtask' } } },
      { type: 'session.text.ended', data: { sessionID: 'ses_subtask', assistantMessageID: 'm1', text: 'Audit clean.' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_subtask' } },
    ]

    const result = replay('ses_root', frames)
    expect(result.finished).toBeNull()
    expect(result.effects).toContainEqual({ type: 'cancelForm', sessionId: 'ses_subtask', formId: 'form_1' })
    expect(result.effects.at(-1)).toEqual({ type: 'armBackgroundGrace' })

    result.run(settleBackgroundGrace(result.state))
    expect(result.finished).toEqual({ stopReason: 'end_turn' })
    expect(result.items.get('tool:ses_subtask')).toMatchObject({
      kind: 'subagent',
      text: 'Audit the changes',
      status: 'completed',
      output: 'Audit clean.',
      subagentId: 'ses_subtask',
      input: { agent: 'reviewer' },
    })
  })

  it('does not block turn completion on long-lived background shells', () => {
    const frames = [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 'tc_sh', name: 'shell', input: { command: 'npm run dev' } } },
      { type: 'session.tool.success', data: { sessionID: 'ses_root', id: 'tc_sh', content: [{ type: 'text', text: 'ready' }], metadata: { shellID: 'sh_1', status: 'running' } } },
      { type: 'session.text.delta', data: { sessionID: 'ses_root', assistantMessageID: 'm1', delta: 'Server is up.' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ]

    const { state, finished } = replay('ses_root', frames)
    expect(finished).toEqual({ stopReason: 'end_turn' })
    expect(turnReply(state)).toBe('Server is up.')
  })

  it('keeps sessionCost separate from per-step cost sums and formats compaction, retries, and provider errors', () => {
    const now = 1_700_000_000_000
    const frames = [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.compaction.started', data: { sessionID: 'ses_root' } },
      { type: 'session.compaction.ended', data: { sessionID: 'ses_root', text: 'Compacted summary.' } },
      {
        type: 'session.retry.scheduled',
        created: now,
        data: {
          sessionID: 'ses_root',
          attempt: 2,
          at: now + 4000,
          error: { status: 429, message: 'Provider returned error', response: { body: '{"error":{"message":"Rate limit"}}' } },
        },
      },
      { type: 'session.step.ended', data: { sessionID: 'ses_root', finish: 'stop', tokens: { input: 500, output: 100 }, cost: 0.02 } },
      { type: 'session.usage.updated', data: { sessionID: 'ses_root', cost: 0.52 } },
      { type: 'session.step.ended', data: { sessionID: 'ses_root', finish: 'stop', tokens: { input: 600, output: 100 }, cost: 0.03 } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ]

    const { state, items } = replay('ses_root', frames, { initialCost: 0.50, now })
    expect(items.get('compaction:1')).toMatchObject({ status: 'completed', text: 'Compacted conversation', output: 'Compacted summary.' })
    expect(items.get('retry:1')).toMatchObject({ type: 'notice', text: 'Retrying in 4s (attempt 2): Rate limit (HTTP 429)' })
    // sessionCost (0.52) is never double-added with stepCost (0.02 + 0.03).
    expect(turnReportedCost(state)).toBe(0.52)
    expect(items.get('usage')).toMatchObject({ tokens: { used: 700, size: 200_000 }, cost: 0.52 })
  })

  it('strips <subagent> wrapper from synchronous subagent output and labels MCP execute calls and preview requests', () => {
    const frames = [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 't1', name: 'subagent', input: { description: 'Quick check' } } },
      { type: 'session.tool.success', data: { sessionID: 'ses_root', id: 't1', content: [{ type: 'text', text: '<subagent id="1">\nAll good.\n</subagent>' }] } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 't2', name: 'execute', input: { code: 'await tools.github.list_prs({})' } } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 't3', name: 'shell', input: { command: 'knecht-preview "check login"' } } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ]

    const { items } = replay('ses_root', frames)
    expect(items.get('tool:t1')).toMatchObject({ kind: 'subagent', status: 'completed', output: 'All good.' })
    expect(items.get('tool:t2')).toMatchObject({ kind: 'other', text: 'github: list_prs' })
    expect(items.get('tool:t3')).toMatchObject({ kind: 'preview', text: 'Asked for the preview' })
  })

  it('names the skill that the agent loads', () => {
    const { items } = replay('ses_root', [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 't1', name: 'skill', input: { id: 'hausstil' } } },
      { type: 'session.tool.success', data: { sessionID: 'ses_root', id: 't1', content: [{ type: 'text', text: 'Write short sentences.' }] } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ])
    expect(items.get('tool:t1')).toMatchObject({ status: 'completed', text: 'skill hausstil' })
  })

  it('decodes execution lifecycle events even when upstream adds unknown or non-standard fields', () => {
    const started = parseOpencodeEvent({ type: 'session.execution.started', data: { sessionID: 'ses_1', futureField: [1, 2, 3] } })
    const failed = parseOpencodeEvent({ type: 'session.execution.failed', data: { sessionID: 'ses_1', error: 12345 } })
    const unknown = parseOpencodeEvent({ type: 'session.future.event', data: { sessionID: 'ses_1' } })

    expect(started?.type).toBe('session.execution.started')
    expect(failed).toEqual({ type: 'session.execution.failed', created: undefined, data: { sessionID: 'ses_1', error: undefined } })
    expect(unknown).toBeNull()
  })

  it('repairs missed text deltas when session.text.ended arrives, preserving earlier parts of the same message', () => {
    const frames = [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      // Part 1 streams completely.
      { type: 'session.text.delta', data: { sessionID: 'ses_root', assistantMessageID: 'm1', delta: 'First part. ' } },
      { type: 'session.text.ended', data: { sessionID: 'ses_root', assistantMessageID: 'm1', text: 'First part. ' } },
      // Part 2 starts streaming, middle delta is dropped during an SSE reconnect, then text.ended carries full part 2.
      { type: 'session.text.delta', data: { sessionID: 'ses_root', assistantMessageID: 'm1', delta: 'Second ' } },
      { type: 'session.text.ended', data: { sessionID: 'ses_root', assistantMessageID: 'm1', text: 'Second complete part.' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ]

    const { state, items, finished } = replay('ses_root', frames)
    expect(finished).toEqual({ stopReason: 'end_turn' })
    expect(turnReply(state)).toBe('First part. Second complete part.')
    expect(items.get('message:1')?.text).toBe('First part. Second complete part.')
  })

  it('applies recovered replies idempotently and settles recovered turns cleanly', () => {
    const state = createTurnState('ses_root')
    const e1 = applyRecoveredReply(state, 'm1', 'Recovered answer')
    const e2 = applyRecoveredReply(state, 'm1', 'Recovered answer')
    const e3 = settleRecoveredTurn(state)

    expect(e1).toHaveLength(1)
    expect(e2).toHaveLength(0)
    expect(e3.at(-1)).toEqual({ type: 'finish', outcome: { stopReason: 'end_turn' } })
    expect(turnReply(state)).toBe('Recovered answer')
  })

  it('finishes the turn when a completed subagent is first seen on tool.success or missed its child end event', () => {
    const firstSeenAtSuccess = replay('ses_root', [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 'tc_sub', name: 'subagent', input: { description: 'Explore' } } },
      { type: 'session.tool.success', data: { sessionID: 'ses_root', id: 'tc_sub', content: [{ type: 'text', text: 'Done.' }], metadata: { sessionID: 'ses_child_late' } } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ])

    expect(firstSeenAtSuccess.finished).toEqual({ stopReason: 'end_turn' })
    expect(firstSeenAtSuccess.items.get('tool:tc_sub')).toMatchObject({ status: 'completed', subagentId: 'ses_child_late', output: 'Done.' })

    const missedChildEnd = replay('ses_root', [
      { type: 'session.execution.started', data: { sessionID: 'ses_root' } },
      { type: 'session.tool.called', data: { sessionID: 'ses_root', id: 'tc_sub', name: 'subagent', input: { description: 'Explore' } } },
      { type: 'session.created', data: { sessionID: 'ses_child_dropped', parentID: 'ses_root', title: 'Explore' } },
      { type: 'session.tool.success', data: { sessionID: 'ses_root', id: 'tc_sub', content: [{ type: 'text', text: 'Done.' }], metadata: { sessionID: 'ses_child_dropped' } } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
    ])

    expect(missedChildEnd.finished).toEqual({ stopReason: 'end_turn' })
  })
})
