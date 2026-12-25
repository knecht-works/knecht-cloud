import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { getSessionRow, makeProject, makeRun } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))

const { db, schema } = await import('#server/db')
const { reapIdleEnvs, stopEnv, stopStrayStacks } = await import('#server/daemon/envs')
const { inMailbox } = await import('#server/daemon/session-env')
const { touchSessionPreview } = await import('#server/stores/sessions')

function makeUpRun(previewLastSeen: Date, tier: 'code' | 'preview' = 'preview') {
  const project = makeProject()
  const run = makeRun(project, [])
  db.update(schema.sessions)
    .set({ envState: 'up', tier, previewLastSeen })
    .where(eq(schema.sessions.id, run.sessionId))
    .run()
  sandbox.stacks.set(run.sessionId, 'running')
  if (tier === 'code') workspace.running.add(run.sessionId)
  return run
}

const STALE = new Date(Date.now() - 3 * 24 * 60 * 60_000)

describe('reapIdleEnvs', () => {
  it('stops a stale code session by removing its workspace, never touching ddev', async () => {
    const code = makeUpRun(STALE, 'code')
    await reapIdleEnvs()
    expect(workspace.running.has(code.sessionId)).toBe(false)
    expect(sandbox.stacks.get(code.sessionId)).toBe('running')
    expect(getSessionRow(code.sessionId).envState).toBe('stopped')
  })

  it('spares a stale env with a running step and resets its idle clock', async () => {
    const busy = makeUpRun(STALE)
    db.insert(schema.runSteps).values({ runId: busy.id, stepIndex: 0, stepId: 'build', type: 'bash' }).run()
    await reapIdleEnvs()
    expect(sandbox.stacks.get(busy.sessionId)).toBe('running')
    const row = getSessionRow(busy.sessionId)
    expect(row.envState).toBe('up')
    expect(row.previewLastSeen!.getTime()).toBeGreaterThan(Date.now() - 60_000)
  })

  it.each(['booting', null] as const)('spares a stale env that a %s operation under way brings back into use', async (operation) => {
    const run = makeUpRun(STALE)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const boot = inMailbox(run.sessionId, operation, async () => {
      await gate
      touchSessionPreview(run.sessionId)
    })
    const reap = reapIdleEnvs()
    release()
    await Promise.all([boot, reap])
    expect(getSessionRow(run.sessionId).envState).toBe('up')
  })

  it('stops the env once the follow-up has finished and the window passed again', async () => {
    const run = makeUpRun(STALE)
    const followup = db.insert(schema.followups).values({
      sessionId: run.sessionId,
      runId: run.id,
      prompt: 'more',
      status: 'running',
    }).returning({ id: schema.followups.id }).get()
    await reapIdleEnvs()
    expect(getSessionRow(run.sessionId).envState).toBe('up')
    db.update(schema.followups).set({ status: 'success' }).where(eq(schema.followups.id, followup.id)).run()
    await reapIdleEnvs()
    expect(getSessionRow(run.sessionId).envState).toBe('up')
    db.update(schema.sessions).set({ previewLastSeen: STALE }).where(eq(schema.sessions.id, run.sessionId)).run()
    await reapIdleEnvs()
    expect(getSessionRow(run.sessionId).envState).toBe('stopped')
  })

  it('still stops a session closed while the reaper\'s stop waits behind work that used it', async () => {
    const run = makeUpRun(STALE)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const revive = inMailbox(run.sessionId, null, async () => {
      await gate
      touchSessionPreview(run.sessionId)
    })
    const reap = reapIdleEnvs()
    const closed = stopEnv(run.sessionId)
    release()
    await Promise.all([revive, reap, closed])
    expect(getSessionRow(run.sessionId).envState).toBe('stopped')
  })
})

describe('stopStrayStacks', () => {
  function makeStray() {
    const run = makeUpRun(new Date())
    db.update(schema.sessions).set({ envState: 'stopped' }).where(eq(schema.sessions.id, run.sessionId)).run()
    return run
  }

  it('stops only the containers of sessions that count as stopped', async () => {
    const up = makeUpRun(new Date())
    const stray = makeStray()
    expect(await stopStrayStacks()).toEqual([`knecht-run-${stray.sessionId}`])
    expect(sandbox.isRunning(stray.sessionId)).toBe(false)
    expect(sandbox.isRunning(up.sessionId)).toBe(true)
  })

  it('spares a session that a start under way brings up', async () => {
    const run = makeStray()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const start = inMailbox(run.sessionId, null, async () => {
      await gate
      db.update(schema.sessions).set({ envState: 'up' }).where(eq(schema.sessions.id, run.sessionId)).run()
    })
    const sweep = stopStrayStacks()
    release()
    await start
    expect(await sweep).toEqual([])
    expect(sandbox.isRunning(run.sessionId)).toBe(true)
  })
})
