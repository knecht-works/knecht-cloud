import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { attachTestObject, getSessionRow, makeProject, makeRun } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

const { db, schema } = await import('#server/db')
const handler = (await import('#server/api/sessions/[id]/status.post')).default

function post(sessionId: number, status: 'open' | 'closed') {
  return callRoute(handler, { method: 'POST', route: '/sessions/:id/status', path: `/sessions/${sessionId}/status`, body: { status } })
}

function upSession(runStatus: 'success' | 'running' = 'success') {
  const run = makeRun(makeProject(), [], { status: runStatus })
  db.update(schema.sessions).set({ envState: 'up', tier: 'preview' }).where(eq(schema.sessions.id, run.sessionId)).run()
  sandbox.stacks.set(run.sessionId, 'running')
  return run.sessionId
}

describe('POST /api/sessions/:id/status', () => {
  it('stops the environment of a session marked done', async () => {
    const sessionId = upSession()
    expect((await post(sessionId, 'closed')).status).toBe(200)
    await vi.waitFor(() => expect(getSessionRow(sessionId).envState).toBe('stopped'))
    expect(sandbox.stacks.get(sessionId)).toBe('stopped')
  })

  it('keeps the environment while a run is still working', async () => {
    const sessionId = upSession('running')
    expect((await post(sessionId, 'closed')).status).toBe(200)
    expect(sandbox.stacks.get(sessionId)).toBe('running')
    expect(getSessionRow(sessionId).envState).toBe('up')
  })

  it('leaves the environment alone when a session is reopened', async () => {
    const sessionId = upSession()
    db.update(schema.sessions).set({ status: 'closed' }).where(eq(schema.sessions.id, sessionId)).run()
    expect((await post(sessionId, 'open')).status).toBe(200)
    expect(sandbox.stacks.get(sessionId)).toBe('running')
  })

  it('marks a session done once all its objects are closed, but leaves reopening to sessions without objects', async () => {
    const sessionId = upSession()
    const pr = attachTestObject(sessionId, { integration: 'github', kind: 'pull_request', key: '3' })
    expect((await post(sessionId, 'closed')).status).toBe(409)
    expect(getSessionRow(sessionId).status).toBe('open')

    db.update(schema.sessionObjects).set({ status: 'closed' }).where(eq(schema.sessionObjects.id, pr.id)).run()
    expect((await post(sessionId, 'closed')).status).toBe(200)
    expect(getSessionRow(sessionId).status).toBe('closed')
    await vi.waitFor(() => expect(getSessionRow(sessionId).envState).toBe('stopped'))

    expect((await post(sessionId, 'open')).status).toBe(409)
    expect(getSessionRow(sessionId).status).toBe('closed')
  })
})
