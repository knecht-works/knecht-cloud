import { describe, expect, it, vi } from 'vitest'
import { makeProject, makeRun } from '../helpers/db'

interface Deferred { resolve: () => void }
const started: number[] = []
const running = new Map<number, Deferred>()

vi.mock('#server/daemon/runner', () => ({
  startRun: (runId: number) => {
    started.push(runId)
    return new Promise<void>((resolve) => {
      running.set(runId, { resolve })
    })
  },
}))
const startedFollowups: number[] = []
vi.mock('#server/daemon/followups', () => ({
  // Flip the row like the real executor's claim does: the .finally()
  // re-dispatch must not find it 'queued' again (endless loop otherwise).
  startFollowup: async (id: number) => {
    startedFollowups.push(id)
    const { db, schema } = await import('#server/db')
    const { eq } = await import('drizzle-orm')
    db.update(schema.followups).set({ status: 'success' }).where(eq(schema.followups.id, id)).run()
  },
}))

const { dispatchRuns } = await import('#server/daemon/dispatcher')

async function finish(runId: number) {
  const { db, schema } = await import('#server/db')
  const { eq } = await import('drizzle-orm')
  db.update(schema.runs).set({ status: 'success' }).where(eq(schema.runs.id, runId)).run()
  running.get(runId)!.resolve()
  running.delete(runId)
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('dispatchRuns per-session serialization', () => {
  it('never runs two runs of one session at once, but fills slots with other sessions', async () => {
    const project = makeProject()
    const first = makeRun(project, [])
    const second = makeRun(project, [], { sessionId: first.sessionId })
    const other = makeRun(project, [])

    dispatchRuns()
    expect(started).toEqual([first.id, other.id])

    await finish(first.id)
    expect(started).toEqual([first.id, other.id, second.id])
    await finish(other.id)
    await finish(second.id)
  })

  it('runs one security run of a workflow per project at a time', async () => {
    const { db, schema } = await import('#server/db')
    const project = makeProject()
    const other = makeProject()
    const workflow = db.insert(schema.workflows).values({ name: 'Security updates', steps: [] }).returning().get()
    const security = { trigger: 'security', workflowId: workflow.id }
    const first = makeRun(project, [], security)
    const second = makeRun(project, [], security)
    const elsewhere = makeRun(other, [], security)
    const before = started.length

    dispatchRuns()
    expect(started.slice(before)).toEqual([first.id, elsewhere.id])

    dispatchRuns()
    expect(started.slice(before)).toEqual([first.id, elsewhere.id])

    await finish(first.id)
    expect(started.slice(before)).toEqual([first.id, elsewhere.id, second.id])
    await finish(elsewhere.id)
    await finish(second.id)
  })

  it('a mention run goes to its follow-up, never the runner, and never blocks it', async () => {
    const { db, schema } = await import('#server/db')
    const project = makeProject()
    const run = makeRun(project, [], { kind: 'mention', workflow: 'Mention', trigger: 'mention' })
    const followup = db.insert(schema.followups).values({
      sessionId: run.sessionId,
      runId: run.id,
      prompt: 'do it',
      origin: 'mention',
    }).returning({ id: schema.followups.id }).get()

    dispatchRuns()
    expect(started).not.toContain(run.id)
    expect(startedFollowups).toContain(followup.id)
  })
})
