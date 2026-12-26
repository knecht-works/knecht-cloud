import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import { getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))

const { reviveEnv, stopEnv } = await import('#server/daemon/envs')
const stopHandler = (await import('#server/api/sessions/[id]/stop.post')).default

function previewRun(envState: 'up' | 'stopped') {
  const project = makeProject()
  return makeRun(project, [], { status: 'success', sessionId: makeSession(project, { envState, tier: 'preview' }).id })
}

let release: null | (() => void) = null

beforeEach(() => {
  release = null
  sandbox.around = async (event, apply) => {
    if (event.op === 'start') {
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    return apply()
  }
})

describe('stopping while the environment starts', () => {
  it('stops the stack a concurrent start creates instead of marking it stopped beside running containers', async () => {
    const { sessionId } = previewRun('up')
    const starting = reviveEnv(sessionId)
    await vi.waitFor(() => expect(release).not.toBeNull())
    const stopping = stopEnv(sessionId, { byHand: true })
    release!()
    await starting
    await stopping
    expect(getSessionRow(sessionId).envState).toBe('stopped')
    expect(sandbox.isRunning(sessionId)).toBe(false)
  })

  it('lets a run reapply a changed environment only through the same guard', async () => {
    const { applyEnvDefinition } = await import('#server/daemon/envs')
    const { sessionId } = previewRun('up')
    sandbox.stacks.set(sessionId, 'running')
    const applying = applyEnvDefinition(sessionId, () => {})
    await vi.waitFor(() => expect(release).not.toBeNull())
    const stopping = stopEnv(sessionId)
    release!()
    await applying
    await stopping
    expect(getSessionRow(sessionId).envState).toBe('stopped')
    expect(sandbox.isRunning(sessionId)).toBe(false)
  })
})

describe('POST /api/sessions/:id/stop', () => {
  it('stops the containers of a session the dashboard already shows as stopped', async () => {
    const run = previewRun('stopped')
    sandbox.stacks.set(run.sessionId, 'running')
    const res = await callRoute(stopHandler, { method: 'POST', route: '/sessions/:id/stop', path: `/sessions/${run.sessionId}/stop` })
    expect(res.status).toBe(200)
    expect(sandbox.stacks.get(run.sessionId)).toBe('stopped')
    expect(getSessionRow(run.sessionId).envState).toBe('stopped')
  })
})
