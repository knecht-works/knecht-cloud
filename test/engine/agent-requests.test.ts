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
const { recoverFollowups, startFollowup } = await import('#server/daemon/followups')
const { stopEnv, archiveEnv, reapExpiredArchives } = await import('#server/daemon/envs')
const { bridgeToken } = await import('#server/utils/agent-bridge')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const { getProject } = await import('#server/stores/projects')
const { onLive, onTopics } = await import('#server/utils/live')
const { deleteSessionRows } = await import('#server/utils/session-delete')
const { syncObjectStatus } = await import('#server/utils/sessions')
const { listSessionViews } = await import('#server/utils/session-view')
const load = (module: Promise<{ default: EventHandler }>) => module.then(m => m.default)
const bridge = await load(import('#server/routes/agent-bridge.post'))
const answerRoute = await load(import('#server/api/sessions/[id]/answers.post'))
const viewRoute = await load(import('#server/api/sessions/[id].get'))
const messageRoute = await load(import('#server/api/sessions/[id]/followups.post'))
const stopTurnRoute = await load(import('#server/api/sessions/[id]/followups/cancel.post'))
const retryRoute = await load(import('#server/api/followups/[id]/retry.post'))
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
const preview = (sessionId: number) => callRoute(bridge, {
  body: { op: 'preview', action: 'start', task: 'open the checkout' },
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
  const queue = (values: Partial<typeof schema.followups.$inferInsert> = {}) =>
    db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'fix the checkout', requestedBy: 'bob', ...values }).returning().get()
  // A whole turn, in which the agent does this. A failing expectation in there would only fail the turn.
  const turn = async (during: () => Promise<unknown>, values: Partial<typeof schema.followups.$inferInsert> = {}) => {
    const { id } = queue(values)
    let failed: unknown
    agent.during = () => during().then(() => {}, (e) => {
      failed = e
    })
    await startFollowup(id)
    agent.during = async () => {}
    if (failed) throw failed
    return id
  }
  return { project, session, run, queue, turn }
}

async function asked({ envState = 'up', ...state }: Partial<Session> = {}, project = makeProject()) {
  const s = setup(state, project)
  const asking = await s.turn(async () => expect((await ask(s.session.id)).status).toBe(200))
  if (envState === 'stopped') {
    db.update(schema.sessions).set({ envState }).where(eq(schema.sessions.id, s.session.id)).run()
    workspace.running.delete(s.session.id)
    if (sandbox.stacks.has(s.session.id)) sandbox.stacks.set(s.session.id, 'stopped')
  }
  return { ...s, asking }
}

beforeEach(() => {
  agent.messages.length = 0
  agent.during = async () => {}
})

describe('knecht-ask', () => {
  it('shows the request on the session, live, and a second one only updates its reason', async () => {
    const { session, turn } = setup()
    const topics: string[] = []
    const off = onTopics(t => topics.push(...t))
    await turn(async () => {
      await ask(session.id, 'STRIPE_KEY', 'the checkout needs it')
      await ask(session.id, 'MAIL_DSN')
      const res = await ask(session.id, 'STRIPE_KEY', 'a test key is enough')
      expect(res.text).toContain('finish your turn')
    })
    const open = [{ kind: 'env', key: 'MAIL_DSN', reason: 'the checkout needs it' }, { kind: 'env', key: 'STRIPE_KEY', reason: 'a test key is enough' }]
    expect(await requestsShown(session.id)).toEqual(open)
    await vi.waitFor(() => expect(topics).toContain(`session:${session.id}`))
    off()
  })

  it.each(['', '1KEY', 'MY-KEY', 'KEY=sk_live_x', 'A B', 'KEY\n'])('refuses %j as a name, without repeating it', async (key) => {
    const { session, turn } = setup()
    await turn(async () => {
      const res = await ask(session.id, key)
      expect(res.status).toBe(400)
      expect(res.text).not.toContain('sk_live_x')
    })
    expect(await requestsShown(session.id)).toEqual([])
  })

  it('suggests a new value for a variable the project has, which the user sees before it replaces anything', async () => {
    const project = makeProject({ envVars: [{ key: 'STRIPE_KEY', value: SECRET }] })
    const { session, turn } = setup({}, project)
    await turn(async () => {
      const res = await ask(session.id, 'STRIPE_KEY', 'the checkout needs it', 'sk_other')
      expect(res.status).toBe(200)
      expect(res.text).not.toContain(SECRET)
      await ask(session.id, 'APP_SECRET', 'any random value', 'abc')
    })
    expect(await requestsShown(session.id)).toEqual([
      { kind: 'env', key: 'STRIPE_KEY', reason: 'the checkout needs it', suggested: 'sk_other', replaces: true },
      { kind: 'env', key: 'APP_SECRET', reason: 'any random value', suggested: 'abc' },
    ])
    expect(envOf(project)).toEqual([{ key: 'STRIPE_KEY', value: SECRET }])
  })

  it('lets the user empty a variable that must not have a value, and boots with it empty', async () => {
    const project = makeProject({ envVars: [{ key: 'TABLE_PREFIX', value: 'a' }] })
    const { session, turn } = setup({ tier: 'preview' }, project)
    await turn(async () => expect((await ask(session.id, 'TABLE_PREFIX', 'the tables have no prefix', '')).status).toBe(200))
    expect(await requestsShown(session.id)).toEqual([{ kind: 'env', key: 'TABLE_PREFIX', reason: 'the tables have no prefix', suggested: '' }])

    expect((await answer(session.id, { key: 'TABLE_PREFIX', value: '' })).status).toBe(200)
    expect(envOf(project)).toEqual([{ key: 'TABLE_PREFIX', value: '' }])
    await startFollowup(queued(session.id)[0]!.id)
    expect(bootedWith(session.id)).toMatch(/TABLE_PREFIX="?$/m)
    expect(agent.messages.at(-1)).toContain('TABLE_PREFIX: it is an env variable of the project now, and set here to an empty value on purpose')
  })

  it('refuses while nothing runs that could use the value', async () => {
    const { session } = setup()
    expect((await ask(session.id)).status).toBe(400)
    expect(await requestsShown(session.id)).toEqual([])
  })

  it('works in a task from the dashboard and in the turns the agent continues it with', async () => {
    const { session, turn } = setup()
    await turn(async () => expect((await question(session.id, 'Which language?')).status).toBe(200))
    await turn(async () => expect((await ask(session.id)).status).toBe(200), { origin: 'agent' })
  })

  it.each([['mention'], ['agent']] as const)('is refused in a turn that answers a thread (%s), which then ends with its reply', async (origin) => {
    const { project, session, turn } = setup()
    const run = makeRun(project, [], { sessionId: session.id, status: 'queued', kind: 'mention' })
    const object = attachTestObject(session.id, { integration: 'github', kind: 'issue', key: '5' })
    await turn(async () => {
      for (const res of [await ask(session.id), await question(session.id, 'Which language?'), await withdraw(session.id, 'STRIPE_KEY')]) {
        expect(res.status).toBe(400)
        expect(res.text).toContain('say in your result what is missing')
      }
    }, { runId: run.id, origin, objectId: object.id, replyTo: { thread: 't1', person: { id: 'gh-1', name: 'ann' } } })
    expect(await requestsShown(session.id)).toEqual([])
    expect(github.comments).toMatchObject([{ issue: 5, body: expect.stringContaining('agent reply') }])
    expect(getRun(run.id).status).toBe('success')
  })

  it('is only known to the agent in a task from the dashboard', async () => {
    const { session, turn } = setup()
    await turn(async () => {})
    expect(agent.messages.at(-1)).toContain('knecht-ask')
    const object = attachTestObject(session.id, { integration: 'github', kind: 'issue', key: '5' })
    await turn(async () => {}, { origin: 'mention', objectId: object.id, replyTo: { thread: 't1', person: { id: 'gh-1', name: 'ann' } } })
    expect(agent.messages.at(-1)).not.toContain('knecht-ask')
    expect(readFileSync('sandbox/opencode/AGENTS.md', 'utf8')).not.toContain('knecht-ask')
  })

  it('is refused in a workflow step', async () => {
    const { project, session, queue } = setup()
    const working = makeRun(project, [], { sessionId: session.id, status: 'running' })
    queue({ runId: working.id, origin: 'workflow', status: 'running' })
    expect((await ask(session.id)).status).toBe(400)
    expect((await question(session.id, 'Which language?')).status).toBe(400)
    expect(await requestsShown(session.id)).toEqual([])
  })
})

describe('answering', () => {
  it('is due in the list of sessions until nothing is open any more', async () => {
    const { project, session, turn } = setup()
    const due = () => listSessionViews(project.id, 1)[0]!.needsAnswer
    expect(due()).toBe(false)
    await turn(async () => {
      await ask(session.id)
      await ask(session.id, 'MAIL_DSN')
    })
    await answer(session.id)
    expect(due()).toBe(true)
    await answer(session.id, { key: 'MAIL_DSN', value: 'smtp://x' })
    expect(due()).toBe(false)
  })

  it('saves the value, replaces a key in place, and queues one turn once nothing is open', async () => {
    const project = makeProject({ envVars: [{ key: 'STRIPE_KEY', value: 'old' }, { key: 'APP_ENV', value: 'local' }] })
    const { session, run, turn } = setup({}, project)
    await turn(async () => {
      await ask(session.id)
      await ask(session.id, 'MAIL_DSN')
    }, { model: 'claude-opus-5-5' })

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
    ['is stopped', { envState: 'stopped' }],
    ['runs', { envState: 'up' }],
  ] as const)('restarts the preview with the value when it %s', async (_, state) => {
    const { session } = await asked({ tier: 'preview', ...state })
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

  it.each(['up', 'stopped'] as const)('gives a session without a preview (%s) a new workspace with the value, and no preview', async (envState) => {
    const { session } = await asked({ envState })
    await answer(session.id)
    workspace.events.length = 0
    workspace.around = async (event, apply) => {
      if (event.op === 'up') expect(bootedWith(session.id)).toContain(`STRIPE_KEY=${SECRET}`)
      return apply()
    }
    await startFollowup(queued(session.id)[0]!.id)
    expect(workspace.ops(session.id).slice(0, 2)).toEqual(['remove', 'up'])
    expect(sandbox.ops(session.id)).not.toContain('start')
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'code', envState: 'up' })
    expect(turns(session.id).at(-1)).toMatchObject({ status: 'success' })
    expect(agent.messages.at(-1)).toContain('STRIPE_KEY: it is an env variable of the project now')
    expect(agent.messages.at(-1)).not.toContain('preview')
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
    const { session } = await asked({ tier: 'preview' })
    await answer(session.id)
    sandbox.around = async (event, apply) => {
      if (event.op === 'start') throw new Error('the web container exited')
      return apply()
    }
    await startFollowup(queued(session.id)[0]!.id)
    expect(agent.messages.at(-1)).toContain('The preview did not restart: the web container exited')
  })

  it('waits for the end of the turn that asked, which may ask for more', async () => {
    const { session, turn } = setup({ tier: 'preview' })
    await turn(async () => {
      await question(session.id, 'Which language?')
      expect((await onId(answerRoute, session.id, { answers: [{ id: getSessionRow(session.id).agentRequests[0]!.id, value: 'German' }] })).status).toBe(200)
      expect(queued(session.id)).toEqual([])
      await ask(session.id)
    })
    expect(queued(session.id)).toEqual([])
    await answer(session.id)
    expect(queued(session.id)).toMatchObject([{ previewAction: 'restart', prompt: expect.stringMatching(/German[^]*STRIPE_KEY/) }])
  })

  it('goes on in a single turn, live, when the agent also asked for a preview', async () => {
    const { session, turn } = setup()
    await turn(async () => {
      expect((await preview(session.id)).status).toBe(200)
      await ask(session.id)
    })
    const events: { type: string }[] = []
    const off = onLive(session.id, e => events.push(e))
    await answer(session.id)
    off()
    expect(queued(session.id)).toMatchObject([{ previewAction: 'start', prompt: expect.stringContaining('open the checkout') }])
    expect(events).toContainEqual(expect.objectContaining({ type: 'followup', followup: expect.objectContaining({ prompt: expect.stringContaining('STRIPE_KEY') }) }))
  })

  it('comes before a preview the same turn wants, but holds up no later turn', async () => {
    const { session, turn } = setup()
    await turn(async () => {
      await ask(session.id)
      const refused = await preview(session.id)
      expect(refused.status).toBe(400)
      expect(refused.text).toContain('still has to answer')
    })
    expect(queued(session.id)).toEqual([])
    await turn(async () => expect((await preview(session.id)).status).toBe(200))
  })

  it('goes on after the server stopped during the turn that asked', async () => {
    const { session, queue } = setup()
    queue({ status: 'running' })
    await ask(session.id)
    await answer(session.id)
    expect(queued(session.id)).toEqual([])
    recoverFollowups('Knecht restarted')
    expect(queued(session.id)).toMatchObject([{ prompt: expect.stringContaining('STRIPE_KEY') }])
  })

  it('neither ends up on a thread nor keeps a mention from its reply', async () => {
    const { project, session, run, turn } = await asked()
    const object = attachTestObject(session.id, { integration: 'github', kind: 'issue', key: '5' })
    const mentionRun = makeRun(project, [], { sessionId: session.id, status: 'queued', kind: 'mention' })
    db.update(schema.followups).set({ runId: mentionRun.id }).where(eq(schema.followups.runId, run.id)).run()
    await turn(() => answer(session.id), { runId: mentionRun.id, origin: 'mention', objectId: object.id, replyTo: { thread: 't1', person: { id: 'gh-1', name: 'ann' } } })
    expect(github.comments).toMatchObject([{ issue: 5, body: expect.stringContaining('agent reply') }])
    expect(queued(session.id)).toMatchObject([{ replyTo: null, prompt: expect.stringContaining('STRIPE_KEY') }])
  })

  it('saves a key over several lines as it is', async () => {
    const { project, session } = await asked()
    const value = '-----BEGIN KEY-----\nab==\n-----END KEY-----'
    expect((await answer(session.id, { key: 'STRIPE_KEY', value })).status).toBe(200)
    expect(envOf(project)).toEqual([{ key: 'STRIPE_KEY', value }])
  })

  it('takes the answer to a question only on one line', async () => {
    const { session, turn } = setup()
    await turn(() => question(session.id, 'Which language?'))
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

  it('saves nothing when one of the keys was never asked for', async () => {
    const { project, session } = await asked()
    expect((await answer(session.id, { key: 'STRIPE_KEY', value: SECRET }, { key: 'PATH', value: '/x' })).status).toBe(409)
    expect(envOf(project)).toEqual([])
    expect(await requestsShown(session.id)).toHaveLength(1)
  })

  it('takes no empty answer to a question', async () => {
    const { session, turn } = setup()
    await turn(() => question(session.id, 'Which language?'))
    expect((await onId(answerRoute, session.id, { answers: [{ id: getSessionRow(session.id).agentRequests[0]!.id, value: ' ' }] })).status).toBe(400)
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
})

describe('a question', () => {
  it('goes on without a boot, with what the user answered', async () => {
    const { session, turn } = setup({ tier: 'preview' })
    await turn(async () => {
      await question(session.id, 'Which language?', ['German', 'English'])
      await question(session.id, 'Is the shop needed?')
    })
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
    await turn(async () => {
      const res = await callRoute(bridge, { body: { op: 'ask', kind: 'dump', text: 'no dump' }, headers: { 'x-knecht-run-id': String(session.id), 'x-knecht-token': bridgeToken(session.id) } })
      expect(res.status).toBe(400)
      expect(res.text).toContain('while the project is set up')
    })
    expect(await requestsShown(session.id)).toEqual([])
  })
})

describe('an answer that waits for another request', () => {
  // The first turn's question is answered while the second one, which asked for a key, still runs.
  async function halfAnswered(during: (sessionId: number) => Promise<unknown>) {
    const s = setup({ tier: 'preview' })
    await s.turn(() => question(s.session.id, 'Which language?'))
    await s.turn(async () => {
      await ask(s.session.id)
      await onId(answerRoute, s.session.id, { answers: [{ id: getSessionRow(s.session.id).agentRequests[0]!.id, value: 'German' }] })
      expect(queued(s.session.id)).toEqual([])
      await during(s.session.id)
    })
    return s
  }

  it('reaches the agent once it withdraws the other one', async () => {
    const { session } = await halfAnswered(async id => expect((await withdraw(id, 'STRIPE_KEY')).status).toBe(200))
    expect(queued(session.id)).toMatchObject([{ previewAction: null, requestedBy: 'bob', prompt: expect.stringContaining('Their answer: German') }])
    expect(queued(session.id)[0]!.prompt).not.toContain('STRIPE_KEY')
  })

  it('goes with the turn the user stops, and does not turn up in a later one', async () => {
    const { session, turn } = await halfAnswered(async id => expect((await onId(stopTurnRoute, id)).status).toBe(200))
    expect(queued(session.id)).toEqual([])
    await turn(() => ask(session.id))
    await answer(session.id)
    expect(queued(session.id)).toMatchObject([{ prompt: expect.not.stringContaining('German') }])
  })
})

describe('an open request', () => {
  it('survives another message and a later turn that is stopped', async () => {
    const { session, queue } = await asked()
    expect((await onId(messageRoute, session.id, { prompt: 'why do you need it?' })).status).toBe(200)
    queue({ status: 'running' })
    expect((await onId(stopTurnRoute, session.id)).status).toBe(200)
    expect(await requestsShown(session.id)).toHaveLength(1)
    expect((await answer(session.id)).status).toBe(200)
  })

  const drops: [string, (s: Awaited<ReturnType<typeof asked>>) => Promise<unknown>][] = [
    ['the turn that asked is stopped', async ({ session, asking }) => {
      db.update(schema.followups).set({ status: 'running' }).where(eq(schema.followups.id, asking)).run()
      return onId(stopTurnRoute, session.id)
    }],
    ['the turn that asked failed and starts over', async ({ session, asking }) => {
      db.update(schema.followups).set({ status: 'failed' }).where(eq(schema.followups.id, asking)).run()
      expect((await onId(retryRoute, asking)).status).toBe(200)
      db.delete(schema.followups).where(eq(schema.followups.id, asking)).run()
      return session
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

  it('goes with its session', async () => {
    const { project, session } = await asked()
    deleteSessionRows(session.id)
    expect((await answer(session.id)).status).toBe(404)
    expect(envOf(project)).toEqual([])
  })
})
