import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EventHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { asc, eq } from 'drizzle-orm'
import type { Project, Session } from '#server/db/schema'
import type { AgentRequest } from '#shared/utils/agent-requests'
import type { EnvVar } from '#shared/utils/env'
import { attachTestObject, getRun, getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'
import { callRoute } from '../helpers/routes'
import { dispatcher } from '../helpers/fakes/dispatcher'
import { github } from '../helpers/fakes/github'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

// The real bridge, endpoint, turns and environment code: only docker, the model and GitHub are fakes.
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/web-container', () => ({ webContainerFailure: async () => '' }))
vi.mock('#server/utils/favicon', () => ({ detectPreviewFavicon: async () => {} }))
vi.mock('#server/daemon/git', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/git')>(),
  currentBranch: async () => 'main',
}))
vi.mock('#server/integrations/assignee', () => ({ takeObject: async () => {}, handBackObject: async () => null }))
vi.mock('#server/utils/member-session', () => {
  const member = async () => ({ id: 1, login: 'ann' })
  return { sessionMember: member, requireMember: member }
})
const agent = vi.hoisted(() => ({ messages: [] as string[], during: async () => {} }))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  runFollowupPrompt: async (rt: { sandbox: { ensureUp: () => Promise<void> } }, message: string) => {
    await rt.sandbox.ensureUp()
    agent.messages.push(message)
    await agent.during()
    return 'agent reply'
  },
}))

const { db, schema } = await import('#server/db')
const { startFollowup } = await import('#server/daemon/followups')
const { stopEnv, archiveEnv, reapExpiredArchives } = await import('#server/daemon/envs')
const { bridgeToken } = await import('#server/utils/agent-bridge')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const { getProject } = await import('#server/stores/projects')
const { onTopics } = await import('#server/utils/live')
const { deleteSessionRows } = await import('#server/utils/session-delete')
const { syncObjectStatus } = await import('#server/utils/sessions')
const load = (module: Promise<{ default: EventHandler }>) => module.then(m => m.default)
const bridge = await load(import('#server/routes/agent-bridge.post'))
const answerRoute = await load(import('#server/api/sessions/[id]/answers.post'))
const viewRoute = await load(import('#server/api/sessions/[id].get'))
const messageRoute = await load(import('#server/api/sessions/[id]/followups.post'))
const stopTurnRoute = await load(import('#server/api/sessions/[id]/followups/cancel.post'))
const cancelRunRoute = await load(import('#server/api/runs/[id]/cancel.post'))
const statusRoute = await load(import('#server/api/sessions/[id]/status.post'))

const SECRET = 'sk_live_never-in-the-chat'
const onId = (handler: EventHandler, id: number, body: object = {}) => callRoute(handler, { route: '/:id', path: `/${id}`, body })
const ask = (sessionId: number, key = 'STRIPE_KEY', reason = 'the checkout needs it', suggested?: string) => callRoute(bridge, {
  body: { op: 'ask-env', key, reason, suggested },
  headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) },
})
const question = (sessionId: number, text: string, options: string[] = []) => callRoute(bridge, {
  body: { op: 'ask', kind: 'question', text, options },
  headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) },
})
const withdraw = (sessionId: number, key: string) => callRoute(bridge, {
  body: { op: 'withdraw', key },
  headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) },
})
const idOf = (sessionId: number, key: string) => getSessionRow(sessionId)?.agentRequests.find(r => r.kind === 'env' && r.key === key)?.id ?? `none-${key}`
const answer = (sessionId: number, ...values: EnvVar[]) => onId(answerRoute, sessionId, {
  answers: (values.length ? values : [{ key: 'STRIPE_KEY', value: SECRET }]).map(({ key, value }) => ({ id: idOf(sessionId, key), value })),
})
const reasonOf = (res: { json: unknown }) => (res.json as { statusMessage: string }).statusMessage
async function requestsShown(sessionId: number): Promise<Omit<AgentRequest, 'id'>[]> {
  const res = await callRoute(viewRoute, { method: 'GET', route: '/:id', path: `/${sessionId}` })
  return (res.json as { requests: AgentRequest[] }).requests.map(({ id: _, ...request }) => request)
}
const turns = (sessionId: number) => db.select().from(schema.followups).where(eq(schema.followups.sessionId, sessionId)).orderBy(asc(schema.followups.id)).all()
const queued = (sessionId: number) => turns(sessionId).filter(t => t.status === 'queued')
const envOf = (project: Project) => getProject(project.id)!.envVars
// What the containers started with.
const bootedWith = (sessionId: number) => readFileSync(join(sessionCheckoutDir(sessionId), '.ddev', 'config.zzz-knecht.yaml'), 'utf8')

function setup(state: Partial<Session> = {}, project = makeProject()) {
  const session = makeSession(project, { envState: 'up', tier: 'code', ...state })
  mkdirSync(join(sessionCheckoutDir(session.id), '.git', 'info'), { recursive: true })
  if (session.envState === 'up') {
    if (session.tier === 'preview') sandbox.stacks.set(session.id, 'running')
    else workspace.running.add(session.id)
  }
  const run = makeRun(project, [], { sessionId: session.id, status: 'success' })
  const turn = (values: Partial<typeof schema.followups.$inferInsert> = {}) =>
    db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'fix the checkout', status: 'running', requestedBy: 'bob', ...values }).returning().get()
  const end = (id: number) => db.update(schema.followups).set({ status: 'success' }).where(eq(schema.followups.id, id)).run()
  return { project, session, run, turn, end }
}

async function asked(state: Partial<Session> = {}, project = makeProject()) {
  const s = setup(state, project)
  const asking = s.turn()
  expect((await ask(s.session.id)).status).toBe(200)
  s.end(asking.id)
  return { ...s, asking }
}

beforeEach(() => {
  agent.messages.length = 0
  agent.during = async () => {}
})

describe('knecht-ask', () => {
  it('shows the request on the session, live, and a second one only updates its reason', async () => {
    const { session, turn } = setup()
    turn()
    const topics: string[] = []
    const off = onTopics(t => topics.push(...t))
    await ask(session.id, 'STRIPE_KEY', 'the checkout needs it')
    await ask(session.id, 'MAIL_DSN')
    const res = await ask(session.id, 'STRIPE_KEY', 'a test key is enough')
    expect(res.text).toContain('finish your turn')
    const open = [{ kind: 'env', key: 'MAIL_DSN', reason: 'the checkout needs it' }, { kind: 'env', key: 'STRIPE_KEY', reason: 'a test key is enough' }]
    expect(await requestsShown(session.id)).toEqual(open)
    await vi.waitFor(() => expect(topics).toContain(`session:${session.id}`))
    off()
  })

  it.each(['', '1KEY', 'MY-KEY', 'KEY=sk_live_x', 'A B', 'KEY\n'])('refuses %j as a name, without repeating it', async (key) => {
    const { session, turn } = setup()
    turn()
    const res = await ask(session.id, key)
    expect(res.status).toBe(400)
    expect(res.text).not.toContain('sk_live_x')
    expect(await requestsShown(session.id)).toEqual([])
  })

  it('suggests a value only for a variable the project does not have', async () => {
    const { session, turn } = setup({}, makeProject({ envVars: [{ key: 'STRIPE_KEY', value: SECRET }] }))
    turn()
    const res = await ask(session.id, 'STRIPE_KEY', 'the checkout needs it', 'sk_other')
    expect(res.status).toBe(400)
    expect(res.text).not.toContain(SECRET)
    expect(await requestsShown(session.id)).toEqual([])

    await ask(session.id, 'STRIPE_KEY', 'the key has expired')
    await ask(session.id, 'APP_SECRET', 'any random value', 'abc')
    expect(await requestsShown(session.id)).toEqual([
      { kind: 'env', key: 'STRIPE_KEY', reason: 'the key has expired' },
      { kind: 'env', key: 'APP_SECRET', reason: 'any random value', suggested: 'abc' },
    ])
  })

  it('refuses while nothing runs that could use the value', async () => {
    const { session } = setup()
    expect((await ask(session.id)).status).toBe(400)
    expect(await requestsShown(session.id)).toEqual([])
  })
})

describe('answering', () => {
  it('saves the value, replaces a key in place, and queues one turn once nothing is open', async () => {
    const project = makeProject({ envVars: [{ key: 'STRIPE_KEY', value: 'old' }, { key: 'APP_ENV', value: 'local' }] })
    const { session, run, turn, end } = setup({}, project)
    const asking = turn({ model: 'claude-opus-5-5' })
    await ask(session.id)
    await ask(session.id, 'MAIL_DSN')
    end(asking.id)

    const first = await answer(session.id)
    expect(first.json).toMatchObject({ requests: [{ key: 'MAIL_DSN', reason: 'the checkout needs it' }] })
    expect(envOf(project)).toEqual([{ key: 'STRIPE_KEY', value: SECRET }, { key: 'APP_ENV', value: 'local' }])
    expect(queued(session.id)).toEqual([])

    await answer(session.id, { key: 'MAIL_DSN', value: 'smtp://x' })
    expect(envOf(project)!.map(v => v.key)).toEqual(['STRIPE_KEY', 'APP_ENV', 'MAIL_DSN'])
    expect(queued(session.id)).toMatchObject([{ origin: 'agent', previewAction: 'restart', runId: run.id, model: 'claude-opus-5-5', requestedBy: 'bob' }])
    expect(await requestsShown(session.id)).toEqual([])
    expect(dispatcher.dispatches).toBeGreaterThan(0)
  })

  it.each([
    ['never booted', { tier: 'code', envState: 'up' }],
    ['its first boot failed', { tier: 'code', envState: 'stopped' }],
    ['its preview is stopped', { tier: 'preview', envState: 'stopped' }],
    ['its preview runs', { tier: 'preview', envState: 'up' }],
  ] as const)('boots the preview with the value when the session %s', async (_, state) => {
    const { session } = await asked(state)
    await answer(session.id)
    sandbox.around = async (event, apply) => {
      if (event.op === 'start') expect(bootedWith(session.id)).toContain(`STRIPE_KEY=${SECRET}`)
      return apply()
    }
    await startFollowup(queued(session.id)[0]!.id)
    expect(sandbox.ops(session.id)).toContain('start')
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
    expect(turns(session.id).at(-1)).toMatchObject({ status: 'success' })
    expect(agent.messages.at(-1)).toContain('STRIPE_KEY: it is an env variable of the project now')
  })

  it('brings an archived session back with the value', async () => {
    const { session } = await asked({ tier: 'preview', envState: 'up' })
    await stopEnv(session.id)
    await archiveEnv(session.id)
    expect(getSessionRow(session.id).envState).toBe('archived')
    expect((await answer(session.id)).status).toBe(200)
    await startFollowup(queued(session.id)[0]!.id)
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
    expect(bootedWith(session.id)).toContain(`STRIPE_KEY=${SECRET}`)
  })

  it('boots with the value even when a boot without it finished in between', async () => {
    const { session } = await asked()
    await answer(session.id)
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    sandbox.stacks.set(session.id, 'running')
    await startFollowup(queued(session.id)[0]!.id)
    expect(sandbox.ops(session.id)).toContain('start')
    expect(bootedWith(session.id)).toContain(`STRIPE_KEY=${SECRET}`)
  })

  it('hands the agent the failure when the preview does not boot with the value either', async () => {
    const { session } = await asked({}, makeProject({ bootCommands: 'composer install' }))
    sandbox.failing.add('bash -lc composer install')
    await answer(session.id)
    await startFollowup(queued(session.id)[0]!.id)
    expect(agent.messages.at(-1)).toContain('The preview did not restart: \'composer install\' exited with code 1')
  })

  it('waits for the running turn, and one that also asked for a preview goes on in a single turn', async () => {
    const { session, turn, end } = setup()
    const asking = turn()
    await ask(session.id)
    db.insert(schema.followups).values({ sessionId: session.id, runId: asking.runId, prompt: 'open the checkout', origin: 'agent', previewAction: 'start' }).run()
    expect((await answer(session.id)).status).toBe(200)
    expect(turns(session.id)[0]!.status).toBe('running')
    end(asking.id)
    expect(queued(session.id)).toMatchObject([{ previewAction: 'restart', prompt: expect.stringContaining('open the checkout') }])
  })

  it('saves a key over several lines as it is', async () => {
    const { project, session } = await asked()
    const value = '-----BEGIN KEY-----\nab==\n-----END KEY-----'
    expect((await answer(session.id, { key: 'STRIPE_KEY', value })).status).toBe(200)
    expect(envOf(project)).toEqual([{ key: 'STRIPE_KEY', value }])
  })

  it('takes the answer to a question only on one line', async () => {
    const { session, turn, end } = setup()
    const asking = turn()
    await question(session.id, 'Which language?')
    end(asking.id)
    const { id } = getSessionRow(session.id)!.agentRequests[0]!
    expect((await onId(answerRoute, session.id, { answers: [{ id, value: 'German\nor English' }] })).status).toBe(400)
    expect((await onId(answerRoute, session.id, { answers: [{ id, value: 'German' }] })).status).toBe(200)
  })

  it('keeps the first of two answers', async () => {
    const { project, session } = await asked()
    const answers = await Promise.all([answer(session.id), answer(session.id, { key: 'STRIPE_KEY', value: 'second' })])
    expect(answers.map(a => a.status).sort()).toEqual([200, 409])
    expect(envOf(project)).toEqual([{ key: 'STRIPE_KEY', value: answers[0]!.status === 200 ? SECRET : 'second' }])
    expect(queued(session.id)).toHaveLength(1)
    expect(reasonOf(answers.find(a => a.status === 409)!)).toContain('Someone may have answered it already')
  })

  it('saves nothing when one of the keys was never asked for, or a value is empty', async () => {
    const { project, session } = await asked()
    expect((await answer(session.id, { key: 'STRIPE_KEY', value: SECRET }, { key: 'PATH', value: '/x' })).status).toBe(409)
    expect((await answer(session.id, { key: 'STRIPE_KEY', value: '' })).status).toBe(400)
    expect(envOf(project)).toEqual([])
    expect(await requestsShown(session.id)).toHaveLength(1)
  })

  it('keeps variables it cannot read and says what to do', async () => {
    const { project, session } = await asked({}, makeProject({ envVars: [{ key: 'APP_ENV', value: 'local' }] }))
    vi.stubEnv('NUXT_SESSION_PASSWORD', 'another-password-that-is-long-enough-1')
    const res = await answer(session.id)
    expect(res.status).toBe(409)
    expect(reasonOf(res)).toContain('NUXT_SESSION_PASSWORD changed')
    expect(await requestsShown(session.id)).toHaveLength(1)
    vi.unstubAllEnvs()
    expect(envOf(project)).toEqual([{ key: 'APP_ENV', value: 'local' }])
  })

  it('leaves the value out of everything but the project', async () => {
    const { session, run } = await asked()
    const res = await answer(session.id)
    await startFollowup(queued(session.id)[0]!.id)
    const view = await callRoute(viewRoute, { method: 'GET', route: '/:id', path: `/${session.id}` })
    const { readRunLog } = await import('#server/stores/runs')
    const everything = JSON.stringify([
      res.json, view.json, agent.messages, readRunLog(run.id, 0),
      ...[schema.sessions, schema.runs, schema.runSteps, schema.followups, schema.agentItems, schema.projects].map(t => db.$client.prepare(`select * from ${t[Symbol.for('drizzle:Name') as never]}`).all()),
    ])
    expect(everything).toContain('STRIPE_KEY')
    expect(everything).not.toContain(SECRET)
  })

  it('answers the thread of the mention that asked, not of a later message', async () => {
    const { project, session, end } = setup()
    const run = makeRun(project, [], { sessionId: session.id, status: 'running', kind: 'mention' })
    const object = attachTestObject(session.id, { integration: 'github', kind: 'issue', key: '5' })
    const mention = db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'fix it', status: 'running', origin: 'mention', objectId: object.id, replyTo: { thread: 't1', person: { id: 'gh-1', name: 'ann' } } }).returning().get()
    await ask(session.id)
    end(mention.id)
    db.update(schema.runs).set({ status: 'success' }).where(eq(schema.runs.id, run.id)).run()
    db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'why?', status: 'success' }).run()

    await answer(session.id)
    expect(getRun(run.id).status).toBe('queued')
    await startFollowup(queued(session.id)[0]!.id)
    expect(github.comments).toMatchObject([{ issue: 5, body: expect.stringContaining('agent reply') }])
    expect(getRun(run.id).status).toBe('success')
  })

  it('continues a workflow step that asked, with what the run found', async () => {
    const { project, session, run } = setup()
    const working = makeRun(project, [], { sessionId: session.id, status: 'running' })
    await ask(session.id)
    db.update(schema.runs).set({ status: 'success' }).where(eq(schema.runs.id, working.id)).run()
    db.update(schema.sessions).set({ agentNotes: 'The checkout throws without a Stripe key.' }).where(eq(schema.sessions.id, session.id)).run()
    await answer(session.id)
    expect(queued(session.id)).toMatchObject([{ runId: working.id, requestedBy: 'ann' }])
    await startFollowup(queued(session.id)[0]!.id)
    expect(agent.messages.at(-1)).toContain('The checkout throws without a Stripe key.')
    expect(run.id).not.toBe(working.id)
  })
})

describe('a question', () => {
  it('goes on without a boot, with what the user answered', async () => {
    const { session, turn, end } = setup({ tier: 'preview' })
    const asking = turn()
    await question(session.id, 'Which language?', ['German', 'English'])
    await question(session.id, 'Is the shop needed?')
    end(asking.id)
    const [first, second] = getSessionRow(session.id).agentRequests
    await onId(answerRoute, session.id, { answers: [{ id: first!.id, value: 'German' }] })
    expect(queued(session.id)).toEqual([])
    await onId(answerRoute, session.id, { answers: [{ id: second!.id, value: 'Not now' }] })
    await startFollowup(queued(session.id)[0]!.id)
    expect(sandbox.ops(session.id)).not.toContain('start')
    expect(agent.messages.at(-1)).toMatch(/Which language\?\s+Their answer: German[^]*Is the shop needed\?\s+Their answer: Not now/)
  })

  it('refuses to ask for a database outside of a project setup', async () => {
    const { session, turn } = setup({ tier: 'preview' })
    turn()
    const res = await callRoute(bridge, { body: { op: 'ask', kind: 'dump', text: 'no dump' }, headers: { 'x-knecht-run-id': String(session.id), 'x-knecht-token': bridgeToken(session.id) } })
    expect(res.status).toBe(400)
    expect(await requestsShown(session.id)).toEqual([])
  })
})

describe('an answer that waits for another request', () => {
  async function halfAnswered() {
    const s = setup({ tier: 'preview' })
    const first = s.turn()
    await question(s.session.id, 'Which language?')
    s.end(first.id)
    const second = s.turn()
    await ask(s.session.id)
    await onId(answerRoute, s.session.id, { answers: [{ id: getSessionRow(s.session.id).agentRequests[0]!.id, value: 'German' }] })
    expect(queued(s.session.id)).toEqual([])
    return { ...s, second }
  }

  it('reaches the agent once it withdraws the other one', async () => {
    const { session, second, end } = await halfAnswered()
    expect((await withdraw(session.id, 'STRIPE_KEY')).status).toBe(200)
    end(second.id)
    expect(queued(session.id)).toMatchObject([{ previewAction: null, requestedBy: 'bob', prompt: expect.stringContaining('Their answer: German') }])
    expect(queued(session.id)[0]!.prompt).not.toContain('STRIPE_KEY')
  })

  it('goes with the turn the user stops, and does not turn up in a later one', async () => {
    const { session, turn, end } = await halfAnswered()
    expect((await onId(stopTurnRoute, session.id)).status).toBe(200)
    expect(queued(session.id)).toEqual([])
    const next = turn()
    await ask(session.id)
    end(next.id)
    await answer(session.id)
    expect(queued(session.id)).toMatchObject([{ prompt: expect.not.stringContaining('German') }])
  })
})

describe('an open request', () => {
  it('survives another message and a later turn that is stopped', async () => {
    const { session, turn } = await asked()
    expect((await onId(messageRoute, session.id, { prompt: 'why do you need it?' })).status).toBe(200)
    turn()
    expect((await onId(stopTurnRoute, session.id)).status).toBe(200)
    expect(await requestsShown(session.id)).toHaveLength(1)
    expect((await answer(session.id)).status).toBe(200)
  })

  const drops: [string, (s: Awaited<ReturnType<typeof asked>>) => Promise<unknown>][] = [
    ['the turn that asked is stopped', async ({ session, asking }) => {
      db.update(schema.followups).set({ status: 'running' }).where(eq(schema.followups.id, asking.id)).run()
      return onId(stopTurnRoute, session.id)
    }],
    ['the conversation is cleared', ({ session }) => onId(messageRoute, session.id, { prompt: '/clear' })],
    ['the session is marked done', ({ session }) => onId(statusRoute, session.id, { status: 'closed' })],
    ['its ticket is closed', async ({ project, session }) => {
      const object = attachTestObject(session.id, { integration: 'github', kind: 'issue', key: '7' })
      return syncObjectStatus(project.id, { integration: 'github', kind: 'issue', key: object.key }, 'closed')
    }],
    ['its archive expires', async ({ session }) => {
      db.update(schema.sessions).set({ envState: 'archived', previewLastSeen: new Date(0) }).where(eq(schema.sessions.id, session.id)).run()
      return reapExpiredArchives()
    }],
  ]
  it.each(drops)('is dropped when %s', async (_, drop) => {
    const s = await asked()
    await drop(s)
    expect(await requestsShown(s.session.id)).toEqual([])
    expect((await answer(s.session.id)).status).toBe(409)
    expect(envOf(s.project)).toEqual([])
    expect(queued(s.session.id)).toEqual([])
  })

  it('is dropped when the run whose step asked is cancelled', async () => {
    const { project, session } = setup()
    const working = makeRun(project, [], { sessionId: session.id, status: 'running' })
    await ask(session.id)
    expect((await onId(cancelRunRoute, working.id)).status).toBe(200)
    expect(await requestsShown(session.id)).toEqual([])
  })

  it('goes with its session', async () => {
    const { project, session } = await asked()
    deleteSessionRows(session.id)
    expect((await answer(session.id)).status).toBe(404)
    expect(envOf(project)).toEqual([])
  })
})
