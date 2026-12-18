import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { eq, type SQL } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { dataDir } from '#server/utils/storage'
import { runLogPath } from '#server/utils/run-logs'
import { appendRunLog } from '#server/stores/runs'
import { getSteps, makeProject, makeRun, makeSession } from '../helpers/db'
import { envs } from '../helpers/fakes/envs'

vi.mock('#server/daemon/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#server/daemon/git')>()
  const { fakeCheckout } = await import('../helpers/local-sandbox')
  return { ...actual, prepareSessionCheckout: fakeCheckout }
})
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/session-sandbox', async () => ({ sessionSandbox: (await import('../helpers/local-sandbox')).sessionSandbox, stopRunProcesses: async () => true }))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))

const { deleteProject } = await import('#server/utils/projects')
const { startRun } = await import('#server/daemon/runner')

function count(table: typeof schema.runs | typeof schema.sessions | typeof schema.runSteps | typeof schema.followups, where: SQL) {
  return db.select().from(table).where(where).all().length
}

function makeDir(...parts: string[]): string {
  const dir = join(dataDir(), ...parts)
  mkdirSync(dir, { recursive: true })
  return dir
}

describe('deleteProject', () => {
  it('drops every row the project owns, trims trigger references and removes its folders', async () => {
    const project = makeProject()
    const other = makeProject()

    const runA = makeRun(project, [], { status: 'success' })
    const runB = makeRun(project, [], { status: 'failed' })
    appendRunLog(runA.id, 'log A\n')
    appendRunLog(runB.id, 'log B\n')
    db.insert(schema.runSteps).values({ runId: runA.id, stepIndex: 0, stepId: 'x', type: 'bash', status: 'success' }).run()
    db.insert(schema.followups).values({ sessionId: runA.sessionId, runId: runA.id, prompt: 'again', origin: 'dashboard', status: 'success' }).run()
    const otherRun = makeRun(other, [], { status: 'success' })
    appendRunLog(otherRun.id, 'other log\n')

    const workflow = db.insert(schema.workflows).values({ name: 'wf', steps: [] }).returning().get()
    const trigger = db.insert(schema.triggers).values({ source: 'schedule', cron: '0 9 * * *', workflowId: workflow.id, projectIds: [project.id, other.id] }).returning().get()

    const dirs = [
      makeDir('dumps', String(project.id)),
      makeDir('shared', String(project.id)),
      makeDir('memory', String(project.id)),
    ]
    const otherDir = makeDir('memory', String(other.id))

    const background = deleteProject(project.id)

    expect(db.select().from(schema.projects).where(eq(schema.projects.id, project.id)).get()).toBeUndefined()
    expect(count(schema.sessions, eq(schema.sessions.projectId, project.id))).toBe(0)
    expect(count(schema.runs, eq(schema.runs.projectId, project.id))).toBe(0)
    expect(count(schema.runSteps, eq(schema.runSteps.runId, runA.id))).toBe(0)
    expect(count(schema.followups, eq(schema.followups.sessionId, runA.sessionId))).toBe(0)
    expect(db.select().from(schema.triggers).where(eq(schema.triggers.id, trigger.id)).get()!.projectIds).toEqual([other.id])

    await background
    expect(envs.sessions('delete')).toEqual(expect.arrayContaining([runA.sessionId, runB.sessionId]))
    for (const dir of dirs) expect(existsSync(dir)).toBe(false)
    expect(existsSync(runLogPath(runA.id))).toBe(false)
    expect(existsSync(runLogPath(runB.id))).toBe(false)

    expect(count(schema.runs, eq(schema.runs.id, otherRun.id))).toBe(1)
    expect(count(schema.sessions, eq(schema.sessions.id, otherRun.sessionId))).toBe(1)
    expect(existsSync(otherDir)).toBe(true)
    expect(existsSync(runLogPath(otherRun.id))).toBe(true)
    expect(envs.sessions('delete')).not.toContain(otherRun.sessionId)
  })

  it('aborts a run executing for the project', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'bash', id: 'forever', command: 'sleep 30' }])
    const done = startRun(run.id, project)
    for (let i = 0; i < 100 && getSteps(run.id).length === 0; i++) await sleep(50)
    expect(getSteps(run.id).length).toBe(1)

    const started = Date.now()
    await deleteProject(project.id)
    await done
    expect(Date.now() - started).toBeLessThan(5000)
    expect(count(schema.runs, eq(schema.runs.id, run.id))).toBe(0)
    expect(count(schema.runSteps, eq(schema.runSteps.runId, run.id))).toBe(0)
  })

  it('cancels a queued follow-up and its mention run with the session', async () => {
    const project = makeProject()
    const session = makeSession(project)
    const mention = makeRun(project, [], { sessionId: session.id, kind: 'mention', workflow: 'Mention', trigger: 'mention' })
    db.insert(schema.followups).values({ sessionId: session.id, runId: mention.id, prompt: 'do it', origin: 'mention' }).run()

    await deleteProject(project.id)
    expect(count(schema.followups, eq(schema.followups.sessionId, session.id))).toBe(0)
    expect(count(schema.runs, eq(schema.runs.id, mention.id))).toBe(0)
    expect(envs.sessions('delete')).toContain(session.id)
  })

  it('is a no-op for an unknown project', async () => {
    await expect(deleteProject(999_999)).resolves.toBeUndefined()
  })
})
