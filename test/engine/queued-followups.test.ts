import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { getRun, makeProject, makeRun } from '../helpers/db'
import { asMember } from '../helpers/login'

vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
vi.mock('#server/daemon/git', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/git')>(),
  currentBranch: async () => 'main',
}))
vi.mock('#server/daemon/run-title', () => ({ titleRun: async () => {} }))

const agent = vi.hoisted(() => ({ turns: [] as { finish: () => void, fail: () => void }[] }))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  runFollowupPrompt: (rt: { signal: AbortSignal }) => new Promise<string>((resolve, reject) => {
    agent.turns.push({ finish: () => resolve('done'), fail: () => reject(new Error('agent exploded')) })
    rt.signal.addEventListener('abort', () => reject(new Error('aborted')))
  }),
}))

const { db, schema } = await import('#server/db')
const { dispatchRuns } = await import('#server/daemon/dispatcher')
const sendHandler = await asMember('ann', (await import('#server/api/sessions/[id]/followups.post')).default)
const stopHandler = (await import('#server/api/sessions/[id]/followups/cancel.post')).default
const retryHandler = (await import('#server/api/followups/[id]/retry.post')).default
const deleteSessionHandler = (await import('#server/api/sessions/[id].delete')).default

function idleSession() {
  const run = makeRun(makeProject(), [], { status: 'success' })
  db.update(schema.sessions).set({ envState: 'up' }).where(eq(schema.sessions.id, run.sessionId)).run()
  return run
}

async function send(sessionId: number, prompt = 'more'): Promise<number> {
  return ((await callRoute(sendHandler, { route: '/sessions/:id/followups', path: `/sessions/${sessionId}/followups`, body: { prompt } })).json as { id: number }).id
}

const status = (id: number) => db.select().from(schema.followups).where(eq(schema.followups.id, id)).get()?.status
const turnStarted = (n: number) => vi.waitFor(() => expect(agent.turns).toHaveLength(n))
const settle = () => new Promise(resolve => setTimeout(resolve, 50))

// No timer runs here: whatever starts, starts without the dispatcher's periodic tick.
describe('work queued behind a chat turn', () => {
  beforeEach(() => {
    agent.turns = []
  })
  afterEach(async () => {
    for (const turn of agent.turns) turn.finish()
    await settle()
  })

  it('starts when the turn ends, in order and one at a time, also after a failed turn', async () => {
    const run = idleSession()
    const [first, second, third] = [await send(run.sessionId), await send(run.sessionId), await send(run.sessionId)]
    await turnStarted(1)
    expect([first, second, third].map(status)).toEqual(['running', 'queued', 'queued'])

    agent.turns[0]!.fail()
    await turnStarted(2)
    expect([first, second, third].map(status)).toEqual(['failed', 'running', 'queued'])

    agent.turns[1]!.finish()
    await turnStarted(3)
    expect([first, second, third].map(status)).toEqual(['failed', 'success', 'running'])
  })

  it('starts when a retried turn ends', async () => {
    const run = idleSession()
    const retried = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'again', status: 'failed' }).returning().get().id
    await callRoute(retryHandler, { route: '/followups/:id/retry', path: `/followups/${retried}/retry` })
    const queued = await send(run.sessionId)
    await turnStarted(1)
    agent.turns[0]!.finish()
    await turnStarted(2)
    expect([retried, queued].map(status)).toEqual(['success', 'running'])
  })

  it('starts a workflow run once the turn is stopped', async () => {
    const run = idleSession()
    await send(run.sessionId)
    await turnStarted(1)
    const next = makeRun(makeProject(), [], { sessionId: run.sessionId })
    dispatchRuns()
    expect(getRun(next.id).status).toBe('queued')
    await callRoute(stopHandler, { route: '/sessions/:id/followups/cancel', path: `/sessions/${run.sessionId}/followups/cancel` })
    await vi.waitFor(() => expect(getRun(next.id).status).not.toBe('queued'))
  })

  it('runs only the message sent right after a stop, not the ones behind it', async () => {
    const run = idleSession()
    const stopped = await send(run.sessionId)
    await turnStarted(1)
    await callRoute(stopHandler, { route: '/sessions/:id/followups/cancel', path: `/sessions/${run.sessionId}/followups/cancel` })
    const [next, last] = [await send(run.sessionId), await send(run.sessionId)]
    await settle()
    expect([stopped, next, last].map(status)).toEqual(['failed', 'running', 'queued'])
    agent.turns[1]!.finish()
    await turnStarted(3)
    expect([next, last].map(status)).toEqual(['success', 'running'])
  })

  it('still waits for a free slot, while a message to an idle session never does', async () => {
    const [chat, ...others] = [idleSession(), idleSession(), idleSession()]
    const first = await send(chat.sessionId)
    await turnStarted(1)
    const slotTurns = others.map(o => db.insert(schema.followups).values({ sessionId: o.sessionId, runId: o.id, prompt: 'x' }).returning().get().id)
    dispatchRuns()
    await turnStarted(3)
    expect(slotTurns.map(status)).toEqual(['running', 'running'])

    const second = await send(chat.sessionId)
    const idle = await send(idleSession().sessionId)
    await turnStarted(4)
    expect(status(idle)).toBe('running')

    agent.turns[0]!.finish()
    await settle()
    expect([first, second].map(status)).toEqual(['success', 'queued'])
    agent.turns[1]!.finish()
    await turnStarted(5)
    expect(status(second)).toBe('running')
  })

  it('survives its session being deleted mid-turn', async () => {
    const run = idleSession()
    const ids = [await send(run.sessionId), await send(run.sessionId)]
    await turnStarted(1)
    await callRoute(deleteSessionHandler, { method: 'DELETE', route: '/sessions/:id', path: `/sessions/${run.sessionId}` })
    await settle()
    expect(ids.map(status)).toEqual([undefined, undefined])
    expect(agent.turns).toHaveLength(1)
  })

  it('leaves a message the database refused to start for a later tick', async () => {
    const run = idleSession()
    db.run(sql`CREATE TRIGGER disk_full BEFORE UPDATE ON followups BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const id = await send(run.sessionId)
      await settle()
      dispatchRuns()
      await settle()
      expect(status(id)).toBe('queued')
      expect(errors).toHaveBeenCalledTimes(2)
      db.run(sql`DROP TRIGGER disk_full`)
      dispatchRuns()
      await turnStarted(1)
      expect(status(id)).toBe('running')
    }
    finally {
      errors.mockRestore()
      db.run(sql`DROP TRIGGER IF EXISTS disk_full`)
    }
  })
})
