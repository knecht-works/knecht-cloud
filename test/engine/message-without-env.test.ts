import { expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun, makeSession } from '../helpers/db'
import { asMember } from '../helpers/login'

const checkout = vi.hoisted(() => ({ fails: false }))
vi.mock('#server/daemon/git', async (importOriginal) => {
  const { fakeCheckout } = await import('../helpers/local-sandbox')
  return {
    ...await importOriginal<typeof import('#server/daemon/git')>(),
    prepareSessionCheckout: async (...args: Parameters<typeof fakeCheckout>) => {
      if (checkout.fails) throw new Error('clone failed')
      return fakeCheckout(...args)
    },
  }
})
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/run-title', () => ({ titleRun: async () => {} }))
vi.mock('#server/daemon/failure-diagnosis', () => ({ diagnoseRunFailure: async () => {} }))
const agent = vi.hoisted(() => ({ prompts: [] as string[] }))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  runFollowupPrompt: async (_rt: unknown, prompt: string) => {
    agent.prompts.push(prompt)
    return 'done'
  },
}))

const { db, schema } = await import('#server/db')
const sendHandler = await asMember('ann', (await import('#server/api/sessions/[id]/followups.post')).default)
const retryHandler = (await import('#server/api/followups/[id]/retry.post')).default

it('starts the environment a session no longer has before the message, and again when a message is retried after that failed', async () => {
  const project = makeProject()
  const { id: sessionId } = makeSession(project, { envState: 'down', branch: 'main' })
  makeRun(project, [], { sessionId, status: 'success' })
  const starts = () => db.select().from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all().slice(1).map(r => r.status)
  const message = (id: number) => db.select().from(schema.followups).where(eq(schema.followups.id, id)).get()!

  checkout.fails = true
  const { id } = (await callRoute(sendHandler, { route: '/sessions/:id/followups', path: `/sessions/${sessionId}/followups`, body: { prompt: 'Make the footer blue' } })).json as { id: number }
  await vi.waitFor(() => expect(message(id)).toMatchObject({ status: 'failed', error: expect.stringContaining('did not start') }))
  expect(starts()).toEqual(['failed'])
  expect(agent.prompts).toEqual([])

  checkout.fails = false
  expect((await callRoute(retryHandler, { route: '/followups/:id/retry', path: `/followups/${id}/retry` })).status).toBe(200)
  await vi.waitFor(() => expect(message(id).status).toBe('success'))
  // The start that failed went on, instead of a second one beside it.
  expect(starts()).toEqual(['success'])
  expect(agent.prompts).toEqual([expect.stringContaining('Make the footer blue')])
})
