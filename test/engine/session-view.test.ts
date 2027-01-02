import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { listSessionViews, requireSessionView } from '#server/utils/session-view'
import { makeProject, makeRun, makeSession } from '../helpers/db'

const at = (s: number) => new Date(s * 1000)

describe('the sessions of a project', () => {
  it('has a session however many runs newer ones had since, the one with the newest run first', () => {
    const project = makeProject()
    const [old, busy] = [makeSession(project), makeSession(project)]
    makeRun(project, [], { sessionId: old.id })
    for (let i = 0; i < 250; i++) makeRun(project, [], { sessionId: busy.id })
    const ids = () => listSessionViews(project.id, 200).map(s => s.id)
    expect(ids()).toEqual([busy.id, old.id])
    makeRun(project, [], { sessionId: old.id })
    expect(ids()).toEqual([old.id, busy.id])
  })

  it('shows a session as its own page does', () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'up', tier: 'preview' })
    makeRun(project, [], { sessionId: session.id, status: 'running' })
    makeRun(project, [], { sessionId: session.id, status: 'queued', kind: 'mention' })
    expect(requireSessionView(session.id)).toMatchObject(listSessionViews(project.id, 1)[0]!)
  })

  it.each(['failed', 'cancelled'] as const)('leaves a %s run behind for as long as a message carries the work on, until a retry of it ends the same way', (status) => {
    const { id: sessionId } = makeSession(makeProject())
    const run = makeRun(makeProject(), [], { sessionId, status, createdAt: at(1_000), finishedAt: at(1_100) })
    const message = (values: Partial<typeof schema.followups.$inferInsert>) =>
      db.insert(schema.followups).values({ sessionId, runId: run.id, prompt: 'x', createdAt: at(900), ...values }).returning().get()
    const state = () => requireSessionView(sessionId).workState

    message({ origin: 'workflow', status: 'success', createdAt: at(1_150), startedAt: at(1_150), finishedAt: at(1_160) })
    const { id } = message({ status: 'queued' })
    const now = (values: Partial<typeof schema.followups.$inferInsert>) => {
      db.update(schema.followups).set(values).where(eq(schema.followups.id, id)).run()
      return state()
    }
    expect(state()).toBe(status)
    // It waited behind the run, so it starts in the second the run ends.
    expect(now({ status: 'running', startedAt: at(1_100) })).toBe('settled')
    expect(now({ status: 'failed' })).toBe(status)
    expect(now({ status: 'queued', createdAt: at(1_200), startedAt: null })).toBe('settled')
    expect(now({ status: 'success', startedAt: at(1_200) })).toBe('settled')
    message({ status: 'failed', createdAt: at(1_250) })
    expect(state()).toBe('settled')
    expect(requireSessionView(sessionId).runs[0]!.status).toBe(status)

    db.update(schema.runs).set({ finishedAt: at(1_300) }).where(eq(schema.runs.id, run.id)).run()
    expect(state()).toBe(status)
  })

  it('was active last when its newest run or message was', () => {
    const project = makeProject()
    const session = makeSession(project)
    const first = makeRun(project, [], { sessionId: session.id, createdAt: at(1_000), finishedAt: at(1_100) })
    makeRun(project, [], { sessionId: session.id, createdAt: at(2_000), startedAt: at(2_050) })
    db.insert(schema.followups).values({ sessionId: session.id, runId: first.id, prompt: 'hi', createdAt: at(3_000), finishedAt: at(3_500) }).run()
    expect(requireSessionView(session.id).lastActivityAt).toEqual(at(3_500))
  })
})
