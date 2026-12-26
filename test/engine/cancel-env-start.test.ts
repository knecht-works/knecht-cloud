import { expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'

// The real environment code under a chat turn: only docker and the agent are fakes.
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/web-container', () => ({ webContainerFailure: async () => '' }))
vi.mock('#server/daemon/git', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/git')>(),
  currentBranch: async () => 'main',
}))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  runFollowupPrompt: async (rt: { sandbox: { ensureUp: () => Promise<void> } }) => {
    await rt.sandbox.ensureUp()
    return 'agent reply'
  },
}))

const { db, schema } = await import('#server/db')
const { cancelFollowupWork, startFollowup } = await import('#server/daemon/followups')
const { rebootEnv } = await import('#server/daemon/envs')
const followupRow = (id: number) => db.select().from(schema.followups).where(eq(schema.followups.id, id)).get()!

it('stops the start of a stopped preview a chat message waits for, but not one somebody else asked for', async () => {
  const idle = (envState: 'stopped') => {
    const session = makeSession(makeProject(), { tier: 'preview', envState })
    const run = makeRun(makeProject(), [], { sessionId: session.id, status: 'success' })
    return { session, turn: db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'more' }).returning().get() }
  }
  const own = idle('stopped')
  const waiting = idle('stopped')
  sandbox.around = async (event, apply) => {
    const result = await apply()
    if (event.op === 'start') cancelFollowupWork({ sessionId: event.sessionId })
    return result
  }

  await startFollowup(own.turn.id)
  expect(followupRow(own.turn.id)).toMatchObject({ status: 'failed', error: 'Cancelled' })
  expect(getSessionRow(own.session.id).envState).toBe('stopped')

  const byHand = rebootEnv(waiting.session.id)
  await startFollowup(waiting.turn.id)
  await byHand
  expect(followupRow(waiting.turn.id)).toMatchObject({ status: 'failed', error: 'Cancelled' })
  expect(getSessionRow(waiting.session.id).envState).toBe('up')
})
