import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { EnvTransition } from '#shared/utils/session'
import { getSessionRow, makeProject, makeRun } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/db-base', () => ({ archiveDbVolume: async () => {} }))

const { db, schema } = await import('#server/db')
const { reconcileEnvStates, reviveEnv } = await import('#server/daemon/envs')
const { sessionArchiveDir, sessionCheckoutDir } = await import('#server/utils/storage')
const { updateSettings } = await import('#server/utils/settings')

function makeSessionInState(envState: 'up' | 'stopped' | 'archived', tier: 'code' | 'preview' = 'preview', envOperation: EnvTransition | null = null) {
  const project = makeProject()
  const run = makeRun(project, [])
  db.update(schema.sessions)
    .set({ envState, tier, envOperation, previewLastSeen: new Date() })
    .where(eq(schema.sessions.id, run.sessionId))
    .run()
  return run
}

describe('reconcileEnvStates', () => {
  it('downgrades an env whose start fails to stopped and forgets its preview IP', async () => {
    const broken = makeSessionInState('up')
    const fine = makeSessionInState('up')
    sandbox.around = async (event, apply) => {
      if (event.op === 'start' && event.sessionId === broken.sessionId) throw new Error('volume gone')
      return apply()
    }
    await reconcileEnvStates()
    expect(getSessionRow(broken.sessionId).envState).toBe('stopped')
    expect(getSessionRow(fine.sessionId).envState).toBe('up')
    expect(sandbox.ops(broken.sessionId)).toContain('forget-preview')
  })

  it('leaves no containers running for an env whose start fails halfway', async () => {
    const run = makeSessionInState('up')
    sandbox.around = async (event, apply) => {
      const result = await apply()
      if (event.op === 'start') throw new Error('web container never became healthy')
      return result
    }
    await reconcileEnvStates()
    expect(getSessionRow(run.sessionId).envState).toBe('stopped')
    expect(sandbox.isRunning(run.sessionId)).toBe(false)
  })

  it.each(['booting', 'rebooting', 'stopping'] as const)('stops a session the daemon left %s', async (operation) => {
    const run = makeSessionInState('up', 'code', operation)
    sandbox.stacks.set(run.sessionId, 'running')
    workspace.running.add(run.sessionId)
    await reconcileEnvStates()
    expect(sandbox.stacks.get(run.sessionId)).toBe('stopped')
    expect(workspace.running.has(run.sessionId)).toBe(false)
    expect(getSessionRow(run.sessionId)).toMatchObject({ envState: 'stopped', envOperation: null })
  })

  function archiveCutShort(snapshotDone: boolean) {
    const run = makeSessionInState('stopped', 'preview', 'archiving')
    mkdirSync(join(sessionCheckoutDir(run.sessionId), '.git'), { recursive: true })
    const archive = join(sessionArchiveDir(run.sessionId), 'checkout.tar.gz')
    mkdirSync(sessionArchiveDir(run.sessionId), { recursive: true })
    writeFileSync(archive, 'earlier archive')
    if (snapshotDone) writeFileSync(join(sessionArchiveDir(run.sessionId), 'snapshot.complete'), '')
    return { run, archive }
  }

  it('keeps the snapshot of an archive the daemon cut short in its teardown', async () => {
    const { run, archive } = archiveCutShort(true)
    await reconcileEnvStates()
    expect(readFileSync(archive, 'utf8')).toBe('earlier archive')
    expect(getSessionRow(run.sessionId).envState).toBe('archived')
  })

  it('snapshots again an archive the daemon cut short before its snapshot was complete', async () => {
    const { run, archive } = archiveCutShort(false)
    await reconcileEnvStates()
    expect(readFileSync(archive, 'utf8')).not.toBe('earlier archive')
    expect(getSessionRow(run.sessionId).envState).toBe('archived')
  })

  it('finishes an expiry the daemon cut short', async () => {
    const run = makeSessionInState('archived', 'preview', 'expiring')
    mkdirSync(sessionArchiveDir(run.sessionId), { recursive: true })
    writeFileSync(join(sessionArchiveDir(run.sessionId), 'checkout.tar.gz'), '')
    await reconcileEnvStates()
    expect(existsSync(sessionArchiveDir(run.sessionId))).toBe(false)
    expect(getSessionRow(run.sessionId)).toMatchObject({ envState: 'down', tier: 'code', envOperation: null })
  })

  it('holds back a revive that arrives while the session is reconciled', async () => {
    const run = makeSessionInState('up', 'code', 'booting')
    // Ahead of the reconcile, the revive would find it up and the reconcile would stop it after.
    await Promise.all([reconcileEnvStates(), reviveEnv(run.sessionId)])
    expect(getSessionRow(run.sessionId).envState).toBe('up')
  })

  function seenAt(sessionId: number, secondsFromNow: number) {
    const at = new Date((Math.floor(Date.now() / 1000) + secondsFromNow) * 1000)
    db.update(schema.sessions).set({ previewLastSeen: at }).where(eq(schema.sessions.id, sessionId)).run()
    return at
  }

  it('brings back only as many previews as the cap allows, the most recently used first', async () => {
    const oldest = makeSessionInState('up')
    const middle = makeSessionInState('up')
    const newest = makeSessionInState('up')
    seenAt(oldest.sessionId, 3600)
    seenAt(middle.sessionId, 3601)
    seenAt(newest.sessionId, 3602)
    updateSettings({ maxRunningPreviews: 2 })
    for (const run of [oldest, middle, newest]) sandbox.stacks.set(run.sessionId, 'running')
    try {
      await reconcileEnvStates()
    }
    finally {
      updateSettings({ maxRunningPreviews: null })
    }
    expect(sandbox.ops(newest.sessionId)).toContain('start')
    expect(sandbox.ops(middle.sessionId)).toContain('start')
    expect(sandbox.ops(oldest.sessionId)).not.toContain('start')
    expect(sandbox.stacks.get(oldest.sessionId)).toBe('stopped')
    expect(getSessionRow(oldest.sessionId)).toMatchObject({ envState: 'stopped', wakeOnVisit: true })
    expect(getSessionRow(newest.sessionId).envState).toBe('up')
  })
})
