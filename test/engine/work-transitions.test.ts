import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Project, NewFollowup, Run } from '#server/db/schema'
import type { Step } from '#shared/utils/workflow'
import type { LiveEvent } from '#server/utils/live'
import type { TranscriptSink } from '#server/daemon/agent'
import { callRoute } from '../helpers/routes'
import { attachTestObject, getRun, getSteps, makeProject, makeRun, makeSession } from '../helpers/db'
import { asMember } from '../helpers/login'

// Real runner, follow-ups, dispatcher and routes: only the containers, the agent and Jira are fakes, each with a hook to hold it.
vi.mock('#server/daemon/git', async (importOriginal) => {
  const { fakeCheckout } = await import('../helpers/local-sandbox')
  return { ...await importOriginal<typeof import('#server/daemon/git')>(), prepareSessionCheckout: fakeCheckout }
})
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/start-page', () => ({ requireStartPage: async () => {} }))
vi.mock('#server/daemon/run-title', () => ({ titleRun: async () => {} }))

const hold = vi.hoisted(() => ({ stopProcesses: async () => {}, closeServer: async () => {} }))
vi.mock('#server/daemon/session-sandbox', async () => ({
  sessionSandbox: (await import('../helpers/local-sandbox')).sessionSandbox,
  stopRunProcesses: async () => {
    await hold.stopProcesses()
    return true
  },
}))
vi.mock('#server/daemon/opencode-server', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/opencode-server')>(),
  closeSessionOpencodeServer: () => hold.closeServer(),
}))

interface Turn { prompt: string, aborted: boolean, say: (text: string) => void, finish: (reply?: string) => void, fail: (message?: string) => void }
const agent = vi.hoisted(() => ({ turns: [] as Turn[] }))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  // Ends only when the test says so, also after an abort: a cancelled turn winds down for a while.
  runFollowupPrompt: (rt: { signal: AbortSignal }, prompt: string, sink: TranscriptSink) => new Promise<string>((resolve, reject) => {
    const turn: Turn = {
      prompt,
      aborted: rt.signal.aborted,
      say: text => sink.item({ key: text, type: 'message', text }),
      finish: (reply = 'done') => resolve(reply),
      fail: (message = 'agent exploded') => reject(new Error(message)),
    }
    rt.signal.addEventListener('abort', () => {
      turn.aborted = true
    })
    agent.turns.push(turn)
  }),
}))

const jira = vi.hoisted(() => ({ holders: new Map<string, string | null>(), comments: [] as { key: string, text: string }[] }))
vi.mock('#server/integrations/jira/api', async importOriginal => ({
  ...await importOriginal<typeof import('#server/integrations/jira/api')>(),
  getJiraIssueFields: async () => ({ reporter: null }),
  getJiraIssuePeople: async (key: string) => ({ assignee: jira.holders.get(key) ? { accountId: jira.holders.get(key), displayName: jira.holders.get(key) } : null, reporter: null }),
  assignJiraIssue: async (key: string, accountId: string | null) => {
    jira.holders.set(key, accountId)
  },
  addJiraComment: async (key: string, body: unknown) => {
    jira.comments.push({ key, text: JSON.stringify(body) })
    return { url: 'https://x' }
  },
}))

const { db, schema } = await import('#server/db')
const { onLive, onTopics } = await import('#server/utils/live')
const { jiraConnection } = await import('#server/integrations/jira/credentials')
const { dispatchRuns, hasRunningWork } = await import('#server/daemon/dispatcher')
const { sessionHasActiveWork } = await import('#server/stores/sessions')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const { readRunLog } = await import('#server/stores/runs')
const { listAgentItems } = await import('#server/stores/agent-items')
const cancelHandler = (await import('#server/api/runs/[id]/cancel.post')).default
const retryRunHandler = (await import('#server/api/runs/[id]/retry.post')).default
const stopHandler = (await import('#server/api/sessions/[id]/followups/cancel.post')).default
const sendHandler = await asMember('ann', (await import('#server/api/sessions/[id]/followups.post')).default)
const deleteHandler = (await import('#server/api/followups/[id].delete')).default
const retryTurnHandler = (await import('#server/api/followups/[id]/retry.post')).default
const recover = (await import('#server/plugins/runs-recover')).default as unknown as () => void

const cancel = (runId: number) => callRoute(cancelHandler, { route: '/runs/:id/cancel', path: `/runs/${runId}/cancel` })
const retryRun = (runId: number) => callRoute(retryRunHandler, { route: '/runs/:id/retry', path: `/runs/${runId}/retry` })
const stop = (sessionId: number) => callRoute(stopHandler, { route: '/sessions/:id/followups/cancel', path: `/sessions/${sessionId}/followups/cancel` })
const send = async (sessionId: number, prompt = 'more') => ((await callRoute(sendHandler, { route: '/sessions/:id/followups', path: `/sessions/${sessionId}/followups`, body: { prompt } })).json as { id: number }).id
const remove = (id: number) => callRoute(deleteHandler, { method: 'DELETE', route: '/followups/:id', path: `/followups/${id}` })
const retryTurn = (id: number) => callRoute(retryTurnHandler, { route: '/followups/:id/retry', path: `/followups/${id}/retry` })

const turnRow = (id: number) => db.select().from(schema.followups).where(eq(schema.followups.id, id)).get()!
const settle = () => new Promise(resolve => setTimeout(resolve, 50))
const turnStarted = (n: number) => vi.waitFor(() => expect(agent.turns).toHaveLength(n))

function gate() {
  let open!: () => void
  let reached!: () => void
  const opened = new Promise<void>(resolve => (open = resolve))
  const arrived = new Promise<void>(resolve => (reached = resolve))
  return { open, arrived, wait: () => (reached(), opened) }
}

const ann = { id: 'ann', name: 'Ann' }
let tickets = 0

// A session whose Jira ticket Knecht was given, with its environment up.
function ticketSession(project: Project = makeProject()) {
  const session = makeSession(project, { envState: 'up', tier: 'code' })
  const key = `T-${++tickets}`
  jira.holders.set(key, 'knecht')
  const object = attachTestObject(session.id, { integration: 'jira', kind: 'issue', key })
  return { project, session, key, object, holder: () => jira.holders.get(key) }
}

type TicketSession = ReturnType<typeof ticketSession>

function mention(at: TicketSession, state: { run?: Partial<Run>, turn?: Partial<NewFollowup> } = {}) {
  const run = makeRun(at.project, [], { sessionId: at.session.id, kind: 'mention', workflow: 'Mention', trigger: 'mention', status: 'queued', objectId: at.object.id, actor: ann, ...state.run })
  return { run, turn: turnOf(at, run, { origin: 'mention', prompt: 'mentioned', ...state.turn }) }
}

function turnOf(at: TicketSession, run: Run, values: Partial<NewFollowup> = {}) {
  const answers = values.origin === 'mention' || values.origin === 'agent' ? { objectId: at.object.id, replyTo: { thread: null, person: ann } } : {}
  return db.insert(schema.followups).values({ sessionId: at.session.id, runId: run.id, prompt: 'x', ...answers, ...values }).returning().get()
}

const finished = (at: TicketSession) => makeRun(at.project, [], { sessionId: at.session.id, status: 'success', actor: ann })

beforeEach(() => {
  agent.turns = []
  jira.comments = []
  hold.stopProcesses = async () => {}
  hold.closeServer = async () => {}
  jiraConnection.save({ siteUrl: 'https://acme.atlassian.net', email: 'knecht@acme.test', apiToken: 't' }, { accountName: 'Knecht', accountId: 'knecht' })
})
afterEach(async () => {
  for (const turn of agent.turns) turn.finish()
  await settle()
  db.update(schema.runs).set({ status: 'cancelled' }).run()
  db.update(schema.followups).set({ status: 'failed' }).run()
})

describe('a workflow run', () => {
  const slowOnce: Step[] = [{ type: 'bash', id: 'work', command: 'test -f marker || { touch marker; exec sleep 30; }' }]

  async function cancelledButWindingDown(at: TicketSession, beforeCancel = async (_run: Run) => {}) {
    const run = makeRun(at.project, slowOnce, { sessionId: at.session.id, actor: ann })
    dispatchRuns()
    await vi.waitFor(() => expect(existsSync(join(sessionCheckoutDir(run.sessionId), 'marker'))).toBe(true))
    await beforeCancel(run)
    const winding = gate()
    hold.stopProcesses = winding.wait
    await cancel(run.id)
    await winding.arrived
    return { run, winding }
  }

  it('retried while its cancelled attempt still winds down runs again, in a log of its own', async () => {
    const { run, winding } = await cancelledButWindingDown(ticketSession())

    expect((await retryRun(run.id)).status).toBe(200)
    expect(getRun(run.id).status).toBe('queued')
    winding.open()
    await vi.waitFor(() => expect(getRun(run.id).status).toBe('success'))
    const { retryLogStarts } = getRun(run.id)
    expect(retryLogStarts).toHaveLength(1)
    expect(readRunLog(run.id, 0, retryLogStarts[0]).text).toMatch(/✗ Cancelled\n$/)
    expect(readRunLog(run.id, retryLogStarts[0]!).text).not.toContain('Cancelled')
  })

  it('cancelled again while its first attempt still winds down hands the ticket back only after that', async () => {
    const at = ticketSession()
    const { run, winding } = await cancelledButWindingDown(at)
    await retryRun(run.id)
    expect((await cancel(run.id)).status).toBe(200)
    await settle()
    expect(at.holder()).toBe('knecht')
    winding.open()
    await vi.waitFor(() => expect(at.holder()).toBe('ann'))
    expect(getRun(run.id).status).toBe('cancelled')
  })

  it('keeps a message sent before its cancel waiting until it has wound down', async () => {
    let id = 0
    const { winding } = await cancelledButWindingDown(ticketSession(), async (run) => {
      id = await send(run.sessionId)
    })
    await settle()
    expect([turnRow(id).status, agent.turns.length, hasRunningWork()]).toEqual(['queued', 0, true])
    winding.open()
    await turnStarted(1)
    expect(turnRow(id).status).toBe('running')
  })

  it('stays cancelled when the cancel lands after its last step', async () => {
    const at = ticketSession()
    const run = makeRun(at.project, [{ type: 'bash', id: 'work', command: 'true' }], { sessionId: at.session.id, prUrl: 'https://x/pull/1' })
    const closing = gate()
    hold.closeServer = closing.wait
    dispatchRuns()
    await closing.arrived
    expect((await cancel(run.id)).status).toBe(200)
    closing.open()
    await vi.waitFor(() => expect(readRunLog(run.id, 0).text).toContain('✗ Cancelled'))
    await settle()
    expect(getRun(run.id).status).toBe('cancelled')
    expect(jira.comments).toEqual([])
  })

  it('cancelled while a step waits for its next attempt ends at once', async () => {
    const at = ticketSession()
    const flaky: Step[] = [{ type: 'bash', id: 'flaky', command: 'exit 1', retry: { attempts: 2, backoffSeconds: 600 } }]
    const run = makeRun(at.project, flaky, { sessionId: at.session.id, actor: ann })
    dispatchRuns()
    await vi.waitFor(() => expect(readRunLog(run.id, 0).text).toContain('Retrying in 600s'))
    await cancel(run.id)

    await vi.waitFor(() => expect(hasRunningWork()).toBe(false))
    expect(getSteps(run.id)).toMatchObject([{ status: 'cancelled', attempt: 1, error: null }])
  })

  it('cancelled while queued hands the ticket back', async () => {
    const at = ticketSession()
    const run = makeRun(at.project, [], { sessionId: at.session.id, status: 'queued', actor: ann })
    await cancel(run.id)
    await vi.waitFor(() => expect(at.holder()).toBe('ann'))
  })
})

describe('a mention and its run', () => {
  it('end together when the queued message is deleted, and the ticket goes back', async () => {
    const at = ticketSession()
    const { run, turn } = mention(at)
    const events: LiveEvent[] = []
    const topics: string[] = []
    const offs = [onLive(at.session.id, e => events.push(e)), onTopics(t => topics.push(...t))]

    expect((await remove(turn.id)).status).toBe(200)

    expect(getRun(run.id)).toMatchObject({ status: 'cancelled', finishedAt: expect.any(Date) })
    expect(sessionHasActiveWork(at.session.id)).toBe(false)
    await vi.waitFor(() => expect(at.holder()).toBe('ann'))
    expect(events).toEqual([{ type: 'followup-removed', sessionId: at.session.id, id: turn.id }])
    await vi.waitFor(() => expect(topics).toContain(`session:${at.session.id}`))
    for (const off of offs) off()
  })

  it('stay in work when only the preview turn the agent queued is deleted', async () => {
    const at = ticketSession()
    const { run } = mention(at)
    dispatchRuns()
    await turnStarted(1)
    const next = turnOf(at, run, { origin: 'agent', previewAction: 'start' })
    await remove(next.id)
    expect(getRun(run.id).status).toBe('running')
    agent.turns[0]!.finish()
    await vi.waitFor(() => expect(getRun(run.id).status).toBe('success'))
  })

  it('go on with the turn the agent queued for its preview', async () => {
    const at = ticketSession()
    const { run } = mention(at)
    dispatchRuns()
    await turnStarted(1)
    const next = turnOf(at, run, { origin: 'agent' })
    agent.turns[0]!.finish('booting')
    await turnStarted(2)
    expect([turnRow(next.id).status, getRun(run.id).status]).toEqual(['running', 'running'])
    agent.turns[1]!.finish()
    await vi.waitFor(() => expect(getRun(run.id).status).toBe('success'))
  })

  it('are both queued again by a retry and succeed together', async () => {
    const at = ticketSession()
    const { run, turn } = mention(at)
    dispatchRuns()
    await turnStarted(1)
    agent.turns[0]!.fail()
    await vi.waitFor(() => expect(getRun(run.id).status).toBe('failed'))
    await vi.waitFor(() => expect(at.holder()).toBe('ann'))

    expect((await retryTurn(turn.id)).status).toBe(200)
    await turnStarted(2)
    expect([turnRow(turn.id).status, getRun(run.id)]).toEqual(['running', expect.objectContaining({ status: 'running', finishedAt: null })])
    agent.turns[1]!.finish()
    await vi.waitFor(() => expect([turnRow(turn.id).status, getRun(run.id).status]).toEqual(['success', 'success']))
  })

  it('leave the run alone when a dashboard message sent to it is retried or deleted', async () => {
    const at = ticketSession()
    const { run } = mention(at, { run: { status: 'success' }, turn: { status: 'success' } })
    const turn = turnOf(at, run, { status: 'failed' })
    const busy = turnOf(at, run, { status: 'running' })
    await retryTurn(turn.id)
    expect([turnRow(turn.id).status, getRun(run.id).status]).toEqual(['queued', 'success'])
    await remove(turn.id)
    expect([turnRow(busy.id).status, getRun(run.id).status]).toEqual(['running', 'success'])
  })

  it('end although the agent queued a preview turn for another mention of the session', async () => {
    const at = ticketSession()
    const waiting = mention(at, { run: { status: 'running' }, turn: { status: 'success' } })
    const { run, turn } = mention(at)
    turnOf(at, waiting.run, { origin: 'agent', previewAction: 'start' })
    dispatchRuns()
    await turnStarted(1)
    expect(turnRow(turn.id).status).toBe('running')
    agent.turns[0]!.finish('the answer')
    await vi.waitFor(() => expect(getRun(run.id).status).toBe('success'))
    expect(jira.comments).toMatchObject([{ key: at.key, text: expect.stringContaining('the answer') }])
    expect(getRun(waiting.run.id).status).toBe('running')
  })

  it('cancelled while queued leave another running turn of the session alone', async () => {
    const at = ticketSession()
    const first = mention(at)
    const second = mention(at)
    dispatchRuns()
    await turnStarted(1)

    expect((await cancel(second.run.id)).status).toBe(200)
    expect([turnRow(second.turn.id), getRun(second.run.id)]).toMatchObject([{ status: 'failed', error: 'Cancelled' }, { status: 'cancelled' }])
    expect(agent.turns[0]!.aborted).toBe(false)

    agent.turns[0]!.finish()
    await vi.waitFor(() => expect(getRun(first.run.id).status).toBe('success'))
  })
})

describe('a chat turn', () => {
  it('retried while its cancelled attempt still winds down is not ended by that attempt', async () => {
    const at = ticketSession()
    const run = finished(at)
    const id = await send(run.sessionId)
    await turnStarted(1)
    agent.turns[0]!.say('first try')
    await stop(run.sessionId)
    expect((await retryTurn(id)).status).toBe(200)
    agent.turns[0]!.say('first try')
    agent.turns[0]!.say('too late')
    expect(listAgentItems([id])).toEqual([])
    agent.turns[0]!.fail('aborted')
    await turnStarted(2)
    await settle()
    expect(turnRow(id)).toMatchObject({ status: 'running', error: null })
    agent.turns[1]!.say('second try')
    agent.turns[1]!.finish()
    await vi.waitFor(() => expect(turnRow(id).status).toBe('success'))
    expect(listAgentItems([id]).map(i => i.text)).toEqual(['second try'])
  })

  it('stopped but still winding down keeps a queued run of its session waiting', async () => {
    const at = ticketSession()
    const run = finished(at)
    await send(run.sessionId)
    await turnStarted(1)
    const next = makeRun(at.project, [], { sessionId: at.session.id })
    await stop(run.sessionId)
    dispatchRuns()
    await settle()
    expect([getRun(next.id).status, hasRunningWork()]).toEqual(['queued', true])
    agent.turns[0]!.fail('aborted')
    await vi.waitFor(() => expect(getRun(next.id).status).toBe('success'))
  })

  it('stays cancelled when its agent finishes anyway', async () => {
    const at = ticketSession()
    const { run, turn } = mention(at)
    dispatchRuns()
    await turnStarted(1)
    await cancel(run.id)
    agent.turns[0]!.finish('too late')
    await vi.waitFor(() => expect(at.holder()).toBe('ann'))
    expect([turnRow(turn.id), getRun(run.id)]).toMatchObject([{ status: 'failed', error: 'Cancelled' }, { status: 'cancelled' }])
    expect(jira.comments).toEqual([])
  })

  it('sent after a stop starts once the first one is gone, and can be stopped as well', async () => {
    const run = finished(ticketSession())
    await send(run.sessionId)
    await turnStarted(1)
    await stop(run.sessionId)
    await send(run.sessionId)
    await settle()
    expect(agent.turns).toHaveLength(1)
    agent.turns[0]!.fail('aborted')
    await turnStarted(2)
    expect((await stop(run.sessionId)).status).toBe(200)
    expect(agent.turns[1]!.aborted).toBe(true)
  })

  it('deleted or stopped while queued hands back the ticket a finished run left to it', async () => {
    for (const end of [(turnId: number) => remove(turnId), (_turnId: number, sessionId: number) => stop(sessionId)]) {
      const at = ticketSession()
      const run = finished(at)
      const turn = turnOf(at, run)
      expect((await end(turn.id, at.session.id)).status).toBe(200)
      await vi.waitFor(() => expect(at.holder()).toBe('ann'))
    }
  })
})

describe('after a daemon restart', () => {
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()

  it('an interrupted run knows the commit it stopped at, tells the ticket and hands it back', async () => {
    const at = ticketSession()
    const setup = makeRun(at.project, [{ type: 'bash', id: 'work', command: 'git -c user.name=t -c user.email=t@t commit -q --allow-empty -m attempt' }], { sessionId: at.session.id })
    dispatchRuns()
    await vi.waitFor(() => expect(getRun(setup.id).status).toBe('success'))
    await vi.waitFor(() => expect(at.holder()).not.toBe('knecht'))
    jira.holders.set(at.key, 'knecht')

    const run = makeRun(at.project, [], { sessionId: at.session.id, status: 'running', actor: ann })
    db.insert(schema.runSteps).values({ runId: run.id, stepIndex: 0, stepId: 'work', type: 'bash', status: 'running' }).run()
    // Cut off before its first step: what the checkout holds is not its work.
    const early = ticketSession()
    const unstarted = makeRun(early.project, [], { sessionId: early.session.id, status: 'running', endSha: 'copied' })
    recover()

    expect(getRun(run.id).status).toBe('failed')
    await vi.waitFor(() => expect(at.holder()).toBe('ann'))
    await vi.waitFor(() => expect(jira.comments.filter(c => c.key === at.key)).toMatchObject([{ text: expect.stringContaining('I could not finish the run for this ticket') }]))
    expect(getRun(run.id).endSha).toBe(git(sessionCheckoutDir(at.session.id), 'rev-parse', 'HEAD'))
    expect(getRun(unstarted.id)).toMatchObject({ status: 'failed', endSha: 'copied' })
  })

  it('an interrupted mention fails with its run and answers the thread', async () => {
    const at = ticketSession()
    const { run, turn } = mention(at, { run: { status: 'running' }, turn: { status: 'running' } })
    recover()
    expect([turnRow(turn.id).status, getRun(run.id).status]).toEqual(['failed', 'failed'])
    await vi.waitFor(() => expect(at.holder()).toBe('ann'))
    expect(jira.comments).toMatchObject([{ key: at.key, text: expect.stringContaining('Interrupted by a daemon restart') }])
  })

  it('a mention whose next turn is still queued goes on with it', async () => {
    const at = ticketSession()
    const { run } = mention(at, { run: { status: 'running' }, turn: { status: 'success' } })
    const next = turnOf(at, run, { origin: 'agent' })
    recover()
    expect([turnRow(next.id).status, getRun(run.id).status]).toEqual(['queued', 'running'])
  })
})
