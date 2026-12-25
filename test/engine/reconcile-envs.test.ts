import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { EnvTransition } from '#shared/utils/run'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { getSessionRow, makeProject, makeRun } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/db-base', () => ({ archiveDbVolume: async () => {} }))

const { db, schema } = await import('#server/db')
const { reconcileEnvStates, reviveEnv } = await import('#server/daemon/envs')
const { KNECHT_CONFIG_FILE, SANDBOX_BINARIES, sharedWebImage } = await import('#server/daemon/sandbox')
const { stageSandboxBinaries } = await import('#server/plugins/agent-tools')
const { failInterruptedSteps } = await import('#server/stores/run-steps')
const { createFollowup, failInterruptedFollowups } = await import('#server/stores/followups')
const { CUT_SHORT_BY_RESTART } = await import('#server/stores/sessions')
const { dataDir, sessionArchiveDir, sessionCheckoutDir, toolsDir } = await import('#server/utils/storage')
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
      updateSettings({ maxRunningPreviews: 100 })
    }
    expect(sandbox.ops(newest.sessionId)).toContain('start')
    expect(sandbox.ops(middle.sessionId)).toContain('start')
    expect(sandbox.ops(oldest.sessionId)).not.toContain('start')
    expect(sandbox.stacks.get(oldest.sessionId)).toBe('stopped')
    expect(getSessionRow(oldest.sessionId)).toMatchObject({ envState: 'stopped', wakeOnVisit: true })
    expect(getSessionRow(newest.sessionId).envState).toBe('up')
  })

  describe('with previews that outlived the restart', () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000)

    function makeRunningPreview() {
      const run = makeSessionInState('up')
      sandbox.stacks.set(run.sessionId, 'running')
      sandbox.createdAt.set(run.sessionId, minutesAgo(60))
      return run
    }

    // In the order of the server's plugins.
    async function restart() {
      const reconciled = reconcileEnvStates()
      failInterruptedSteps(CUT_SHORT_BY_RESTART)
      failInterruptedFollowups(CUT_SHORT_BY_RESTART)
      await reconciled
    }

    const started = (sessionId: number) => sandbox.ops(sessionId).includes('start')

    function startRunningStep(runId: number) {
      db.insert(schema.runSteps).values({ runId, stepIndex: 0, stepId: 'shell', type: 'shell', status: 'running' }).run()
    }

    it('keeps one that still runs whole and connects it to the new Knecht', async () => {
      const run = makeRunningPreview()
      const lastSeen = seenAt(run.sessionId, -1800)
      await restart()
      expect(started(run.sessionId)).toBe(false)
      expect(sandbox.ops(run.sessionId)).toContain('wire')
      expect(getSessionRow(run.sessionId)).toMatchObject({ envState: 'up', previewLastSeen: lastSeen })
    })

    it('keeps one whose dev server answers and starts it again once that is dead', async () => {
      const run = makeRunningPreview()
      db.update(schema.sessions).set({ previewPort: 5173 }).where(eq(schema.sessions.id, run.sessionId)).run()
      const devServer = createServer((_, res) => res.writeHead(500).end()).listen(PREVIEW_FORWARD_PORT, '127.0.0.1')
      await once(devServer, 'listening')
      await restart()
      expect(started(run.sessionId)).toBe(false)
      devServer.close()
      devServer.closeAllConnections()
      await restart()
      expect(started(run.sessionId)).toBe(true)
    })

    it('starts one that is only half up', async () => {
      const run = makeRunningPreview()
      sandbox.halfUp.add(run.sessionId)
      await restart()
      expect(started(run.sessionId)).toBe(true)
    })

    it.each([
      ['step', (run: ReturnType<typeof makeRun>) => startRunningStep(run.id)],
      ['chat turn', (run: ReturnType<typeof makeRun>) => createFollowup({ sessionId: run.sessionId, runId: run.id, prompt: 'go on', status: 'running' })],
    ])('starts one whose %s was cut short, and keeps it at the restart after', async (_, begin) => {
      const run = makeRunningPreview()
      begin(run)
      await restart()
      expect(started(run.sessionId)).toBe(true)

      sandbox.events = []
      sandbox.createdAt.set(run.sessionId, new Date(Date.now() + 1000))
      await restart()
      expect(started(run.sessionId)).toBe(false)
    })

    it('still starts one with cut short work when the restart itself was cut short', async () => {
      const run = makeRunningPreview()
      startRunningStep(run.id)
      failInterruptedSteps(CUT_SHORT_BY_RESTART)
      await restart()
      expect(started(run.sessionId)).toBe(true)
    })

    it.each([
      ['opencode', () => join(toolsDir(), 'opencode.version')],
      ['ddev', () => join(dataDir(), 'ddev-warmed')],
    ])('starts one that runs on the %s version from before the update', async (_, path) => {
      const file = path()
      mkdirSync(toolsDir(), { recursive: true })
      writeFileSync(file, 'new')
      try {
        utimesSync(file, minutesAgo(90), minutesAgo(90))
        const run = makeRunningPreview()
        await restart()
        expect(started(run.sessionId)).toBe(false)

        sandbox.events = []
        utimesSync(file, minutesAgo(1), minutesAgo(1))
        await restart()
        expect(started(run.sessionId)).toBe(true)
        // ddev could not replace a network that Knecht already joined.
        expect(sandbox.ops(run.sessionId)).not.toContain('wire')
      }
      finally {
        rmSync(file)
      }
    })

    it('starts one again only when an update brings other sandbox binaries', async () => {
      const shipped = join(dataDir(), 'shipped')
      const ship = async (bytes: string) => {
        for (const name of SANDBOX_BINARIES) writeFileSync(join(shipped, name), bytes)
        await stageSandboxBinaries(shipped)
      }
      mkdirSync(shipped, { recursive: true })
      try {
        await ship('v1')
        for (const name of SANDBOX_BINARIES) utimesSync(join(toolsDir(), name), minutesAgo(90), minutesAgo(90))
        const run = makeRunningPreview()
        await ship('v1')
        await restart()
        expect(started(run.sessionId)).toBe(false)

        await ship('v2')
        await restart()
        expect(started(run.sessionId)).toBe(true)
      }
      finally {
        for (const name of SANDBOX_BINARIES) rmSync(join(toolsDir(), name), { force: true })
      }
    })

    it('starts one again only when an update brings another agent browser', async () => {
      const run = makeRunningPreview()
      const ddevDir = join(sessionCheckoutDir(run.sessionId), '.ddev')
      mkdirSync(ddevDir, { recursive: true })
      const startedOn = (image: string) => writeFileSync(join(ddevDir, KNECHT_CONFIG_FILE), `name: demo\nwebimage: ${image}\n`)
      startedOn(await sharedWebImage())
      await restart()
      expect(started(run.sessionId)).toBe(false)

      startedOn('knecht-web:before-the-update')
      await restart()
      expect(started(run.sessionId)).toBe(true)
    })

    it('counts a kept preview towards the cap and stops the rest', async () => {
      const older = makeRunningPreview()
      const newer = makeRunningPreview()
      seenAt(older.sessionId, 7200)
      seenAt(newer.sessionId, 7201)
      updateSettings({ maxRunningPreviews: 1 })
      try {
        await restart()
      }
      finally {
        updateSettings({ maxRunningPreviews: 100 })
      }
      expect(sandbox.ops(newer.sessionId)).not.toContain('start')
      expect(sandbox.isRunning(newer.sessionId)).toBe(true)
      expect(sandbox.isRunning(older.sessionId)).toBe(false)
      expect(getSessionRow(older.sessionId).envState).toBe('stopped')
    })

    it('lets a message through on a kept preview while others start one at a time', async () => {
      const kept = makeRunningPreview()
      const lost = [makeSessionInState('up'), makeSessionInState('up')]
      seenAt(kept.sessionId, -1800)
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let starting = 0
      let atOnce = 0
      sandbox.around = async (event, apply) => {
        if (event.op !== 'start') return apply()
        atOnce = Math.max(atOnce, ++starting)
        await gate
        starting--
        return apply()
      }
      const reconciled = restart()
      const late = reviveEnv(lost[1]!.sessionId)
      await reviveEnv(kept.sessionId)
      expect(lost.some(run => sandbox.isRunning(run.sessionId))).toBe(false)
      release()
      await Promise.all([reconciled, late])
      expect(atOnce).toBe(1)
      expect(lost.every(run => sandbox.isRunning(run.sessionId))).toBe(true)
      expect(started(kept.sessionId)).toBe(false)
    })
  })
})
