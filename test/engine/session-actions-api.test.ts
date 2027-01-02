import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import fc from 'fast-check'
import type { EventHandler } from 'h3'
import { describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun, makeSession } from '../helpers/db'
import { isActiveStatus } from '#shared/utils/run'
import { ENV_STATES, SESSION_ACTIONS, SESSION_TIERS, type SessionAction } from '#shared/utils/session'
import type { Step } from '#shared/utils/workflow'

// Accepted actions stop at the edge to docker and the agent: only whether they are accepted is asked here.
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
vi.mock('#server/daemon/envs', async (importOriginal) => {
  const { archiveExpiresAt, envTransition, lostPreviews } = await importOriginal<typeof import('#server/daemon/envs')>()
  const { module } = await import('../helpers/fakes/envs')
  return { ...module, archiveExpiresAt, envTransition, lostPreviews }
})
vi.mock('#server/daemon/session-sandbox', () => ({ stopRunProcesses: async () => true }))
vi.mock('#server/daemon/ide', () => ({ ideStaged: () => false, ideMountMissing: async () => false, startRunIde: async () => {} }))
vi.mock('#server/daemon/db-base', () => ({ replaceDbBaseWithSession: async () => {} }))
vi.mock('#server/daemon/terminal', () => ({}))
vi.mock('#server/daemon/run-title', () => ({ titleRun: async () => {} }))
vi.mock('#server/integrations/assignee', () => ({ handBackObject: async () => {}, takeObject: async () => {} }))
vi.mock('#server/utils/member-session', () => {
  const member = async () => ({ id: 1, login: 'ann' })
  return { sessionMember: member, requireMember: member }
})

const { db, schema } = await import('#server/db')
const { inMailbox } = await import('#server/daemon/session-env')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const view = (await import('#server/api/sessions/[id].get')).default
const terminal = (await import('#server/api/sessions/[id]/terminal')).default

const endpoint = (load: Promise<{ default: EventHandler }>) => load.then(m => m.default)
const ENDPOINTS = {
  again: await endpoint(import('#server/api/runs/[id]/again.post')),
  retry: await endpoint(import('#server/api/runs/[id]/retry.post')),
  cancel: await endpoint(import('#server/api/runs/[id]/cancel.post')),
  stop: await endpoint(import('#server/api/sessions/[id]/stop.post')),
  archive: await endpoint(import('#server/api/sessions/[id]/archive.post')),
  start: await endpoint(import('#server/api/sessions/[id]/start.post')),
  ide: await endpoint(import('#server/api/sessions/[id]/ide.post')),
  followups: await endpoint(import('#server/api/sessions/[id]/followups.post')),
  retryTurn: await endpoint(import('#server/api/followups/[id]/retry.post')),
  preview: await endpoint(import('#server/api/sessions/[id]/preview.post')),
  dbBase: await endpoint(import('#server/api/sessions/[id]/db-base.post')),
  cancelEnv: await endpoint(import('#server/api/sessions/[id]/cancel-env.post')),
}

interface Answer { status: number, reason: string }
interface Asked { sessionId: number, runId: number }

async function post(handler: EventHandler, id: number, body: object = {}): Promise<Answer> {
  const res = await callRoute(handler, { route: '/:id', path: `/${id}`, body })
  return { status: res.status, reason: (res.json as { statusMessage?: string } | null)?.statusMessage ?? '' }
}

async function openTerminal({ sessionId }: Asked): Promise<Answer> {
  const upgrade = (terminal as unknown as { __websocket__: { upgrade: (request: unknown) => Promise<void> } }).__websocket__.upgrade
  try {
    await upgrade({ headers: new Headers({ host: 'knecht.test' }), url: `/api/sessions/${sessionId}/terminal` })
    return { status: 101, reason: '' }
  }
  catch (e) {
    return { status: (e as Response).status, reason: await (e as Response).text() }
  }
}

function retryTurn({ sessionId, runId }: Asked): Promise<Answer> {
  const turn = db.insert(schema.followups).values({ sessionId, runId, prompt: 'x', status: 'failed' }).returning().get()
  return post(ENDPOINTS.retryTurn, turn.id)
}

// One call per endpoint, with every action it carries out.
const CALLS: { actions: SessionAction[], call: (asked: Asked) => Promise<Answer> }[] = [
  { actions: ['cancelRun'], call: ({ runId }) => post(ENDPOINTS.cancel, runId) },
  { actions: ['runAgain'], call: ({ runId }) => post(ENDPOINTS.again, runId) },
  { actions: ['retry'], call: ({ runId }) => post(ENDPOINTS.retry, runId) },
  { actions: ['terminal'], call: openTerminal },
  { actions: ['ide'], call: ({ sessionId }) => post(ENDPOINTS.ide, sessionId) },
  { actions: ['stop'], call: ({ sessionId }) => post(ENDPOINTS.stop, sessionId) },
  { actions: ['archive'], call: ({ sessionId }) => post(ENDPOINTS.archive, sessionId) },
  { actions: ['start'], call: ({ sessionId }) => post(ENDPOINTS.start, sessionId) },
  { actions: ['startPreview'], call: ({ sessionId }) => post(ENDPOINTS.preview, sessionId) },
  { actions: ['replaceDbBase'], call: ({ sessionId }) => post(ENDPOINTS.dbBase, sessionId) },
  { actions: ['cancel'], call: ({ sessionId }) => post(ENDPOINTS.cancelEnv, sessionId) },
]
const MESSAGES = [({ sessionId }: Asked) => post(ENDPOINTS.followups, sessionId, { prompt: 'more' }), retryTurn]

const workflow = db.insert(schema.workflows).values({ name: 'session-actions', steps: [{ type: 'bash', command: 'true', id: 'work' }] }).returning().get()
const BOOT: Step = { type: 'ddev-start', id: 'boot' }
const WORK: Step = { type: 'bash', id: 'work', command: 'true' }
const RUNS = {
  'workflow': { workflowId: workflow.id, steps: [WORK] },
  'workflow with a boot step': { workflowId: workflow.id, steps: [BOOT, WORK] },
  'deleted workflow': { workflowId: null, steps: [WORK] },
  'workflow without a step snapshot': { workflowId: workflow.id, steps: null },
  'deleted workflow without a step snapshot': { workflowId: null, steps: null },
  'new preview session': { workflowId: null, steps: [BOOT] },
  'new code session': { workflowId: null, steps: [] },
  'mention': { workflowId: null, steps: null, kind: 'mention' },
} satisfies Record<string, Partial<typeof schema.runs.$inferInsert>>

const aRun = {
  run: fc.constantFrom(...Object.keys(RUNS) as (keyof typeof RUNS)[]),
  status: fc.constantFrom('queued', 'running', 'success', 'failed', 'cancelled'),
}
const situations = fc.record({
  ...aRun,
  later: fc.option(fc.record(aRun)),
  envState: fc.constantFrom(...ENV_STATES),
  tier: fc.constantFrom(...SESSION_TIERS),
  operation: fc.constantFrom(null, null, 'rebooting', 'stopping'),
  otherWork: fc.constantFrom(null, null, null, null, 'running message', 'queued message', 'running run', 'queued run'),
  bootedBefore: fc.boolean(),
  stepDone: fc.boolean(),
  checkout: fc.boolean(),
  writtenSince: fc.constantFrom(null, 'success', 'failed'),
})
type Situation = typeof situations extends fc.Arbitrary<infer T> ? T : never

async function inSituation<T>(s: Situation, ask: (sessionId: number) => Promise<T>): Promise<T> {
  const project = makeProject()
  const session = makeSession(project, { envState: s.envState, tier: s.tier })
  if (s.bootedBefore) {
    const earlier = makeRun(project, [BOOT], { sessionId: session.id, status: 'success' })
    db.insert(schema.runSteps).values({ runId: earlier.id, stepIndex: 0, stepId: 'boot', type: 'ddev-start', status: 'success' }).run()
  }
  const [workStatus, work] = (s.otherWork?.split(' ') ?? []) as ['queued' | 'running', 'message' | 'run'] | []
  if (work === 'run') makeRun(project, [], { sessionId: session.id, status: workStatus })
  const run = makeRun(project, [], { sessionId: session.id, status: s.status, ...RUNS[s.run] })
  if (work === 'message') db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'x', status: workStatus }).run()
  if (s.stepDone) db.insert(schema.runSteps).values({ runId: run.id, stepIndex: 0, stepId: 'done', type: 'bash', status: 'success' }).run()
  if (s.checkout) mkdirSync(join(sessionCheckoutDir(session.id), '.git'), { recursive: true })
  if (s.later) makeRun(project, [], { sessionId: session.id, status: s.later.status, ...RUNS[s.later.run] })

  if (s.writtenSince) db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'x', status: s.writtenSince, createdAt: new Date(Date.now() + 60_000) }).run()

  if (!s.operation) return ask(session.id)
  let answer!: Promise<T>
  await inMailbox(session.id, s.operation, () => (answer = ask(session.id)).catch(() => {})).catch(() => {})
  return answer
}

async function viewOf(sessionId: number) {
  const res = await callRoute(view, { method: 'GET', route: '/:id', path: `/${sessionId}` })
  return res.json as { actions: SessionAction[], currentRunId: number, preview: string, workState: string }
}

describe('session actions', () => {
  it('has an endpoint for every action', () => {
    expect([...new Set(CALLS.flatMap(c => c.actions))].sort()).toEqual([...SESSION_ACTIONS].sort())
  })

  it('takes a message in every situation', async () => {
    await fc.assert(fc.asyncProperty(situations, async (situation) => {
      for (const call of MESSAGES) {
        expect(await inSituation(situation, async sessionId => call({ sessionId, runId: (await viewOf(sessionId)).currentRunId }))).toEqual({ status: 200, reason: '' })
      }
    }), { numRuns: 100 })
  }, 60_000)

  it('offers exactly what the endpoints accept, and every refusal names its reason', async () => {
    await fc.assert(fc.asyncProperty(situations, async (situation) => {
      const { actions, workState } = await inSituation(situation, viewOf)
      if (workState === 'settled') expect(actions).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(retry|runAgain)$/)]))
      const idle = !situation.operation && !situation.otherWork && !isActiveStatus(situation.status) && !isActiveStatus(situation.later?.status)
      for (const { actions: carriedOut, call } of CALLS) {
        const answer = await inSituation(situation, async sessionId => call({ sessionId, runId: (await viewOf(sessionId)).currentRunId }))
        // An idle session that already counts as stopped can still be stopped, in case its containers run on.
        const accepted = carriedOut.some(a => actions.includes(a)) || (carriedOut[0] === 'stop' && idle)
        expect({ action: carriedOut[0], ...answer }).toEqual({
          action: carriedOut[0],
          status: accepted ? expect.toSatisfy((s: number) => s < 400) : 409,
          reason: accepted ? '' : expect.stringMatching(/\w/),
        })
      }
    }), { numRuns: 100 })
  }, 60_000)

  it.each(['up', 'stopped', 'archived', 'down'] as const)('finishes a cancelled preview start in the same run when the environment is %s', async (envState) => {
    const project = makeProject()
    const session = makeSession(project, { envState, tier: 'code' })
    const boot = makeRun(project, [], { sessionId: session.id, status: 'cancelled', ...RUNS['new preview session'] })
    expect(await viewOf(session.id)).toMatchObject({
      primaryAction: 'start',
      actions: expect.not.arrayContaining(['retry']),
    })
    expect((await post(ENDPOINTS.preview, session.id)).status).toBe(409)
    expect((await post(ENDPOINTS.start, session.id)).status).toBe(200)
    expect(db.select().from(schema.runs).where(eq(schema.runs.sessionId, session.id)).all()).toMatchObject([{ id: boot.id, status: 'queued' }])
  })

  it.each([
    ['preview', true, [{ type: 'ddev-start', commands: 'php craft up' }]],
    ['code', false, []],
  ] as const)('starts a %s session in place once its archive is deleted', async (_tier, bootedBefore, steps) => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'down', tier: 'code', branch: 'feat/dates' })
    const run = makeRun(project, [], { sessionId: session.id, status: 'success', ...RUNS.workflow })
    if (bootedBefore) {
      db.insert(schema.runSteps).values({ runId: run.id, stepIndex: 0, stepId: 'boot', type: 'ddev-start', status: 'success', params: { type: 'ddev-start', commands: 'php craft up' } }).run()
    }
    expect(await viewOf(session.id)).toMatchObject({ primaryAction: 'start' })
    expect((await post(ENDPOINTS.start, session.id)).status).toBe(200)
    expect(db.select().from(schema.runs).where(eq(schema.runs.sessionId, session.id)).all()).toMatchObject([
      { id: run.id, status: 'success' },
      { status: 'queued', branch: 'feat/dates', steps },
    ])
  })

  it('brings the environment back without queueing a run that has no steps left to run', async () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'stopped' })
    const run = makeRun(project, [], { sessionId: session.id, status: 'cancelled', ...RUNS['deleted workflow without a step snapshot'] })
    expect((await post(ENDPOINTS.start, session.id)).status).toBe(200)
    expect(db.select().from(schema.runs).where(eq(schema.runs.id, run.id)).get()!.status).toBe('cancelled')
  })

  it.each(['up', 'stopped', 'archived', 'down'] as const)('leads out of a failed boot with an action it offers when the environment is %s', async (envState) => {
    const failed = (kind: keyof typeof RUNS) => {
      const project = makeProject()
      return viewOf(makeRun(project, [], { sessionId: makeSession(project, { envState, tier: 'code' }).id, status: 'failed', ...RUNS[kind] }).sessionId)
    }
    expect(await failed('new preview session')).toMatchObject({ preview: 'unfinished', primaryAction: 'start' })
    expect(await failed('workflow with a boot step')).toMatchObject({ preview: 'unfinished', primaryAction: 'runAgain', actions: expect.arrayContaining(['retry']) })
  })

  it.each([
    ['workflow', 'runAgain'],
    ['deleted workflow', 'retry'],
    ['new preview session', 'start'],
  ] as const)('takes a message after a cancelled %s and still offers to go on with it', async (kind, primaryAction) => {
    const project = makeProject()
    const run = makeRun(project, [], { sessionId: makeSession(project, { envState: 'stopped' }).id, status: 'cancelled', ...RUNS[kind] })
    expect(await viewOf(run.sessionId)).toMatchObject({ primaryAction })
    expect((await post(ENDPOINTS.followups, run.sessionId, { prompt: 'Skip the tests and commit' })).status).toBe(200)
  })

  it.each(Object.keys(RUNS) as (keyof typeof RUNS)[])('never leaves a session without a next step when someone writes after a failed %s', async (kind) => {
    for (const envState of ENV_STATES) {
      const project = makeProject()
      const { id: sessionId } = makeSession(project, { envState, tier: 'code' })
      const run = makeRun(project, [], { sessionId, status: 'failed', finishedAt: new Date(Date.now() - 60_000), ...RUNS[kind] })
      db.insert(schema.followups).values({ sessionId, runId: run.id, prompt: 'x', status: 'success' }).run()
      expect(await viewOf(sessionId)).toMatchObject({ workState: 'settled', preview: 'none', primaryAction: envState === 'up' ? 'startPreview' : 'start' })
      for (const endpoint of [ENDPOINTS.retry, ENDPOINTS.again]) expect((await post(endpoint, run.id)).status).toBe(409)
      expect((await post(ENDPOINTS.preview, sessionId)).status).toBe(200)
    }
  })

  it('offers to start a preview whose boot step the failed run had skipped', async () => {
    const project = makeProject()
    const steps: Step[] = [{ type: 'if', id: 'only_ui', condition: { all: [] }, steps: [BOOT] } as unknown as Step, WORK]
    const { sessionId, id } = makeRun(project, steps, { sessionId: makeSession(project, { envState: 'up', tier: 'code' }).id, status: 'failed', workflowId: workflow.id })
    db.insert(schema.runSteps).values({ runId: id, stepIndex: 0, stepId: 'only_ui', type: 'if', status: 'success' }).run()
    expect(await viewOf(sessionId)).toMatchObject({ preview: 'none', actions: expect.arrayContaining(['startPreview']) })
  })

  it('cancels the run at work, not the one that waits behind it', async () => {
    const project = makeProject()
    const { id: sessionId } = makeSession(project, { tier: 'code' })
    const boot = makeRun(project, [], { sessionId, status: 'running', ...RUNS['new preview session'] })
    const mention = makeRun(project, [], { sessionId, status: 'queued', ...RUNS.mention })
    expect(await viewOf(sessionId)).toMatchObject({ currentRunId: boot.id, preview: 'booting', actions: expect.arrayContaining(['cancelRun']) })
    expect((await post(ENDPOINTS.cancel, boot.id)).status).toBe(200)
    expect(await viewOf(sessionId)).toMatchObject({ currentRunId: mention.id, actions: expect.arrayContaining(['cancelRun']) })
  })
})
