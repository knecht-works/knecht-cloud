import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import fc from 'fast-check'
import type { EventHandler } from 'h3'
import { describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import { makeProject, makeRun, makeSession } from '../helpers/db'
import type { Run } from '#server/db/schema'
import { ENV_STATES, isActiveStatus, SESSION_ACTIONS, SESSION_TIERS, type SessionAction } from '#shared/utils/run'
import type { Step } from '#shared/utils/workflow'

// Accepted actions stop at the edge to docker and the agent: only whether they are accepted is asked here.
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
vi.mock('#server/daemon/envs', async (importOriginal) => {
  const { archiveExpiresAt, envTransition, previewLost } = await importOriginal<typeof import('#server/daemon/envs')>()
  const { module } = await import('../helpers/fakes/envs')
  return { ...module, archiveExpiresAt, envTransition, previewLost }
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
const view = (await import('#server/api/runs/[id].get')).default
const terminal = (await import('#server/api/runs/[id]/terminal')).default

const endpoint = (load: Promise<{ default: EventHandler }>) => load.then(m => m.default)
const ENDPOINTS = {
  again: await endpoint(import('#server/api/runs/[id]/again.post')),
  retry: await endpoint(import('#server/api/runs/[id]/retry.post')),
  cancel: await endpoint(import('#server/api/runs/[id]/cancel.post')),
  stop: await endpoint(import('#server/api/runs/[id]/stop.post')),
  archive: await endpoint(import('#server/api/runs/[id]/archive.post')),
  start: await endpoint(import('#server/api/runs/[id]/start.post')),
  ide: await endpoint(import('#server/api/runs/[id]/ide.post')),
  followups: await endpoint(import('#server/api/runs/[id]/followups.post')),
  retryTurn: await endpoint(import('#server/api/followups/[id]/retry.post')),
  preview: await endpoint(import('#server/api/sessions/[id]/preview.post')),
  dbBase: await endpoint(import('#server/api/sessions/[id]/db-base.post')),
  cancelEnv: await endpoint(import('#server/api/sessions/[id]/cancel-env.post')),
}

interface Answer { status: number, reason: string }

async function post(handler: EventHandler, id: number, body: object = {}): Promise<Answer> {
  const res = await callRoute(handler, { route: '/:id', path: `/${id}`, body })
  return { status: res.status, reason: (res.json as { statusMessage?: string } | null)?.statusMessage ?? '' }
}

async function openTerminal(run: Run): Promise<Answer> {
  const upgrade = (terminal as unknown as { __websocket__: { upgrade: (request: unknown) => Promise<void> } }).__websocket__.upgrade
  try {
    await upgrade({ headers: new Headers({ host: 'knecht.test' }), url: `/api/runs/${run.id}/terminal` })
    return { status: 101, reason: '' }
  }
  catch (e) {
    return { status: (e as Response).status, reason: await (e as Response).text() }
  }
}

function retryTurn(run: Run): Promise<Answer> {
  const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'x', status: 'failed' }).returning().get()
  return post(ENDPOINTS.retryTurn, turn.id)
}

// One call per endpoint, with every action it carries out.
const CALLS: { actions: SessionAction[], call: (run: Run) => Promise<Answer> }[] = [
  { actions: ['cancelRun'], call: run => post(ENDPOINTS.cancel, run.id) },
  { actions: ['runAgain'], call: run => post(ENDPOINTS.again, run.id) },
  { actions: ['retry'], call: run => post(ENDPOINTS.retry, run.id) },
  { actions: ['terminal'], call: openTerminal },
  { actions: ['ide'], call: run => post(ENDPOINTS.ide, run.id) },
  { actions: ['stop'], call: run => post(ENDPOINTS.stop, run.id) },
  { actions: ['archive'], call: run => post(ENDPOINTS.archive, run.id) },
  { actions: ['start'], call: run => post(ENDPOINTS.start, run.id) },
  { actions: ['startPreview'], call: run => post(ENDPOINTS.preview, run.sessionId) },
  { actions: ['replaceDbBase'], call: run => post(ENDPOINTS.dbBase, run.sessionId) },
  { actions: ['cancel'], call: run => post(ENDPOINTS.cancelEnv, run.sessionId) },
  { actions: ['followup'], call: run => post(ENDPOINTS.followups, run.id, { prompt: 'more' }) },
  { actions: ['followup'], call: retryTurn },
]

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

const RUN_ACTIONS: SessionAction[] = ['cancelRun', 'runAgain', 'retry']

const aRun = {
  run: fc.constantFrom(...Object.keys(RUNS) as (keyof typeof RUNS)[]),
  status: fc.constantFrom('queued', 'running', 'success', 'failed', 'cancelled'),
}
const situations = fc.record({
  ...aRun,
  // Set when the request names a run that is not the session's latest.
  later: fc.option(fc.record(aRun)),
  envState: fc.constantFrom(...ENV_STATES),
  tier: fc.constantFrom(...SESSION_TIERS),
  operation: fc.constantFrom(null, null, 'rebooting', 'stopping'),
  otherWork: fc.constantFrom(null, null, null, null, 'running message', 'queued message', 'running run', 'queued run'),
  bootedBefore: fc.boolean(),
  stepDone: fc.boolean(),
  checkout: fc.boolean(),
})
type Situation = typeof situations extends fc.Arbitrary<infer T> ? T : never

async function inSituation<T>(s: Situation, ask: (run: Run, latest: Run) => Promise<T>): Promise<T> {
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
  const latest = s.later ? makeRun(project, [], { sessionId: session.id, status: s.later.status, ...RUNS[s.later.run] }) : run

  if (!s.operation) return ask(run, latest)
  let answer!: Promise<T>
  await inMailbox(session.id, s.operation, () => (answer = ask(run, latest)).catch(() => {})).catch(() => {})
  return answer
}

async function viewOf(run: Run) {
  const res = await callRoute(view, { method: 'GET', route: '/:id', path: `/${run.id}` })
  return res.json as { actions: SessionAction[], followupRefusal: string | null }
}

describe('session actions', () => {
  it('has an endpoint for every action', () => {
    expect([...new Set(CALLS.flatMap(c => c.actions))].sort()).toEqual([...SESSION_ACTIONS].sort())
  })

  it('offers exactly what the endpoints accept, and every refusal names its reason', async () => {
    await fc.assert(fc.asyncProperty(situations, async (situation) => {
      const { actions, followupRefusal } = await inSituation(situation, viewOf)
      expect(actions.includes('followup')).toBe(followupRefusal === null)
      const idle = !situation.operation && !situation.otherWork && !isActiveStatus(situation.status) && !isActiveStatus(situation.later?.status)
      for (const { actions: carriedOut, call } of CALLS) {
        const answer = await inSituation(situation, call)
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
    expect(await viewOf(boot)).toMatchObject({
      primaryAction: 'start',
      actions: expect.not.arrayContaining(['retry']),
      followupRefusal: envState === 'down' ? expect.any(String) : null,
    })
    expect((await post(ENDPOINTS.preview, session.id)).status).toBe(409)
    expect((await post(ENDPOINTS.start, boot.id)).status).toBe(200)
    expect(db.select().from(schema.runs).where(eq(schema.runs.sessionId, session.id)).all()).toMatchObject([{ id: boot.id, status: 'queued' }])
  })

  it('brings the environment back without queueing a run that has no steps left to run', async () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'stopped' })
    const run = makeRun(project, [], { sessionId: session.id, status: 'cancelled', ...RUNS['deleted workflow without a step snapshot'] })
    expect((await post(ENDPOINTS.start, run.id)).status).toBe(200)
    expect(db.select().from(schema.runs).where(eq(schema.runs.id, run.id)).get()!.status).toBe('cancelled')
  })

  it.each(['up', 'stopped', 'archived', 'down'] as const)('leads out of a failed boot with an action it offers when the environment is %s', async (envState) => {
    const failed = (kind: keyof typeof RUNS) => {
      const project = makeProject()
      return viewOf(makeRun(project, [], { sessionId: makeSession(project, { envState, tier: 'code' }).id, status: 'failed', ...RUNS[kind] }))
    }
    expect(await failed('new preview session')).toMatchObject({ bootUnfinished: false, primaryAction: 'start' })
    expect(await failed('workflow with a boot step')).toMatchObject({ bootUnfinished: true, primaryAction: 'runAgain', actions: expect.arrayContaining(['retry']) })
  })

  it.each([
    ['workflow', 'runAgain'],
    ['deleted workflow', 'retry'],
    ['new preview session', 'start'],
  ] as const)('takes a message after a cancelled %s and still offers to go on with it', async (kind, primaryAction) => {
    const project = makeProject()
    const run = makeRun(project, [], { sessionId: makeSession(project, { envState: 'stopped' }).id, status: 'cancelled', ...RUNS[kind] })
    expect(await viewOf(run)).toMatchObject({ primaryAction, followupRefusal: null })
    expect((await post(ENDPOINTS.followups, run.id, { prompt: 'Skip the tests and commit' })).status).toBe(200)
  })

  it('offers what belongs to the session alike, whichever of its runs is opened', async () => {
    await fc.assert(fc.asyncProperty(situations, async (situation) => {
      const [named, latest] = await inSituation(situation, async (run, latest) => [await viewOf(run), await viewOf(latest)] as const)
      const ofSession = (actions: SessionAction[]) => actions.filter(a => !RUN_ACTIONS.includes(a))
      expect(ofSession(named.actions)).toEqual(ofSession(latest.actions))
      expect(named.followupRefusal).toBe(latest.followupRefusal)
    }), { numRuns: 200 })
  }, 60_000)
})
