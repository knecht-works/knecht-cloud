import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun, makeSession, sessionObjectOf } from '../helpers/db'
import { dispatcher } from '../helpers/fakes/dispatcher'

vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))

const { db, schema } = await import('#server/db')
const startHandler = (await import('#server/api/projects/[id]/sessions.post')).default
const previewHandler = (await import('#server/api/sessions/[id]/preview.post')).default

function start(projectId: number, body: Record<string, unknown> = {}) {
  return callRoute(startHandler, { route: '/projects/:id/sessions', path: `/projects/${projectId}/sessions`, body })
}

function addPreview(sessionId: number) {
  return callRoute(previewHandler, { route: '/sessions/:id/preview', path: `/sessions/${sessionId}/preview`, body: {} })
}

function runOf(res: { json: unknown }) {
  const { id } = res.json as { id: number }
  return db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()!
}

describe('POST /api/projects/:id/sessions', () => {
  it('starts a session without a workflow that boots a preview', async () => {
    const project = makeProject()
    const res = await start(project.id, { preview: true })
    expect(res.status).toBe(200)
    const run = runOf(res)
    expect(run).toMatchObject({ workflow: 'New Preview Session', workflowId: null, trigger: 'manual', status: 'queued', branch: 'main' })
    expect(run.steps).toEqual([{ type: 'ddev-start', id: 'boot-preview' }])
    const session = db.select().from(schema.sessions).where(eq(schema.sessions.id, run.sessionId)).get()!
    expect(session).toMatchObject({ projectId: project.id, branch: 'main' })
    expect(sessionObjectOf(session.id).objectKind).toBeNull()
    expect(dispatcher.dispatches).toBe(1)
  })
  it('refuses an unknown project', async () => {
    expect((await start(999_999)).status).toBe(404)
  })
})

describe('POST /api/sessions/:id/preview', () => {
  it('refuses a session that already has a preview', async () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'up', tier: 'preview' })
    makeRun(project, [], { sessionId: session.id, status: 'success' })
    const res = await addPreview(session.id)
    expect(res.status).toBe(409)
    expect(res.json).toMatchObject({ statusMessage: 'This session already has a preview.' })
  })

  it('refuses an unknown session', async () => {
    expect((await addPreview(999_999)).status).toBe(404)
  })
})
