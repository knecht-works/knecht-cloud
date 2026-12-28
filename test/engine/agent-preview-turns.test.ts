import { beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Project, Session } from '#server/db/schema'
import type { PreviewAction } from '#shared/utils/followup'
import { readRunLog } from '#server/stores/runs'
import { attachTestObject, getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'
import { github } from '../helpers/fakes/github'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

// The real environment code under the agent's turns: only docker, the agent and the integrations are fakes.
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
const dbVolumes = vi.hoisted(() => ({ cloned: [] as string[], removed: [] as number[], base: null as { volume: string, database: string } | null }))
vi.mock('#server/daemon/db-base', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/db-base')>(),
  removeDbVolumes: async (sessionId: number) => {
    dbVolumes.removed.push(sessionId)
  },
  cloneDbBase: async (_sessionId: number, base: { volume: string }) => {
    dbVolumes.cloned.push(base.volume)
  },
  sessionDbBase: async () => {
    if (!dbVolumes.base) throw new Error('Dump import failed: boom')
    return dbVolumes.base
  },
}))
vi.mock('#server/daemon/web-container', () => ({ webContainerFailure: async () => '' }))
const page = vi.hoisted(() => ({ problem: null as string | null }))
vi.mock('#server/daemon/page-check', () => ({ startPageProblem: async () => page.problem }))
vi.mock('#server/utils/favicon', () => ({ detectPreviewFavicon: async () => {} }))
vi.mock('#server/daemon/git', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/git')>(),
  currentBranch: async () => 'main',
}))
vi.mock('#server/integrations/assignee', () => ({ takeObject: async () => {}, handBackObject: async () => null }))
const agent = vi.hoisted(() => ({ reply: async (): Promise<string> => 'agent reply', messages: [] as string[] }))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  runFollowupPrompt: async (rt: { sandbox: { ensureUp: () => Promise<void> } }, message: string) => {
    await rt.sandbox.ensureUp()
    agent.messages.push(message)
    return agent.reply()
  },
}))

const { db, schema } = await import('#server/db')
const { cancelFollowupWork, startFollowup } = await import('#server/daemon/followups')
const { rebootEnv } = await import('#server/daemon/envs')
// The dev container sets them, CI does not: replies here carry no session footer either way.
delete process.env.KNECHT_BASE_URL
delete process.env.KNECHT_BASE_DOMAIN

beforeEach(() => {
  dbVolumes.cloned.length = 0
  dbVolumes.removed.length = 0
  dbVolumes.base = null
  page.problem = null
  agent.reply = async () => 'agent reply'
})

const replyTo = { thread: 't1', person: { id: 'gh-1', name: 'ann' } }
const followupRow = (id: number) => db.select().from(schema.followups).where(eq(schema.followups.id, id)).get()!
const items = (followupId: number) => db.select().from(schema.agentItems).where(eq(schema.agentItems.followupId, followupId)).all()
const bootCommands = (sessionId: number) => sandbox.commands(sessionId).filter(c => c.startsWith('bash -lc '))

function mentionSession(project: Project, state: Partial<Session> = {}) {
  const session = makeSession(project, { envState: 'up', tier: 'code', ...state })
  if (session.envState === 'up') {
    if (session.tier === 'preview') sandbox.stacks.set(session.id, 'running')
    else workspace.running.add(session.id)
  }
  const run = makeRun(project, [], { sessionId: session.id, status: 'queued', kind: 'mention' })
  const object = attachTestObject(session.id, { integration: 'github', kind: 'issue', key: '5' })
  const mention = db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'check the footer', origin: 'mention', objectId: object.id, replyTo }).returning().get()
  const agentTurn = (previewAction: PreviewAction) => db.insert(schema.followups)
    .values({ sessionId: session.id, runId: run.id, prompt: 'look at the footer', origin: 'agent', objectId: object.id, replyTo, previewAction }).returning().get()
  return { session, run, mention, agentTurn }
}

function bootedBefore(project: Project, sessionId: number, commands: string) {
  const setup = makeRun(project, [], { sessionId, status: 'success' })
  db.insert(schema.runSteps).values({ runId: setup.id, stepIndex: 0, stepId: 'boot', type: 'ddev-start', origin: 'workflow', params: { commands }, status: 'success' }).run()
  return setup
}

describe('an agent turn after knecht-preview', () => {
  it('boots the preview, then answers the thread once and finishes the mention run', async () => {
    const project = makeProject()
    const { session, run, mention, agentTurn } = mentionSession(project)
    const setup = makeRun(project, [], { sessionId: session.id, status: 'success' })
    let turn: ReturnType<typeof agentTurn> | undefined
    agent.reply = async () => {
      turn = agentTurn('start')
      return 'Booting the preview to check the footer.'
    }
    await startFollowup(mention.id)
    expect(github.comments).toHaveLength(0)
    expect(db.select().from(schema.runs).where(eq(schema.runs.id, run.id)).get()!.status).toBe('running')

    agent.reply = async () => 'The footer links work.'
    await startFollowup(turn!.id)
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
    expect(items(turn!.id).map(i => i.text)).toContain('Booted the preview')
    expect(readRunLog(setup.id, 0).text).toContain('▶ ddev-start')
    expect(db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, setup.id)).all()).toMatchObject([{ type: 'ddev-start', origin: 'followup', status: 'success' }])
    expect(agent.messages.at(-1)).toContain('Knecht booted the preview you asked for with knecht-preview.')
    expect(agent.messages.at(-1)).toContain('What you wanted to do with it: look at the footer')
    expect(github.comments).toMatchObject([{ issue: 5, body: 'The footer links work.' }])
    expect(db.select().from(schema.runs).where(eq(schema.runs.id, run.id)).get()!.status).toBe('success')
  })

  it('tells the agent that the site it booted does not work', async () => {
    const { session, agentTurn } = mentionSession(makeProject())
    vi.stubEnv('KNECHT_BASE_URL', 'http://knecht.test')
    page.problem = 'The start page returns HTTP 503.'
    const turn = agentTurn('start')
    await startFollowup(turn.id)
    expect(agent.messages.at(-1)).toContain('But the site does not work: The start page returns HTTP 503.')
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
    vi.unstubAllEnvs()
  })

  it('hands the agent the end of the log when the boot fails, in a workspace, and still answers', async () => {
    const project = makeProject({ bootCommands: 'composer install' })
    const { session, agentTurn } = mentionSession(project)
    sandbox.failing.add('bash -lc composer install')
    const turn = agentTurn('start')
    agent.reply = async () => 'The preview does not boot: composer install fails.'
    await startFollowup(turn.id)
    expect(items(turn.id)).toMatchObject([{ kind: 'preview', status: 'failed', text: 'The preview did not boot', output: '\'composer install\' exited with code 1' }])
    expect(agent.messages.at(-1)).toContain('did not boot: \'composer install\' exited with code 1')
    expect(agent.messages.at(-1)).toMatch(/The end of its log:\n[\s\S]*▶ composer install/)
    expect(agent.messages.at(-1)).toContain('this turn runs in a workspace')
    expect(agent.messages.at(-1)).toContain('run knecht-preview again')
    expect(workspace.ops(session.id).at(-1)).toBe('remove')
    expect(followupRow(turn.id).status).toBe('success')
    expect(github.comments.at(-1)).toMatchObject({ issue: 5, body: 'The preview does not boot: composer install fails.' })
  })

  it('boots a lost preview fully in its own step, so even a failure before the boot reaches the agent', async () => {
    const project = makeProject({ database: 'mariadb:11.8', dbDumpPath: '/uploads/project.sql.gz', bootCommands: 'composer install' })
    const { session, agentTurn } = mentionSession(project)
    bootedBefore(project, session.id, 'npm ci')
    const failed = agentTurn('start')
    await startFollowup(failed.id)
    expect(agent.messages.at(-1)).toContain('did not boot: Dump import failed: boom')
    expect(followupRow(failed.id).status).toBe('success')

    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const retry = agentTurn('start')
    await startFollowup(retry.id)
    expect(dbVolumes.cloned).toEqual(['knecht-base-1'])
    expect(bootCommands(session.id)).toEqual(['bash -lc composer install', 'bash -lc npm ci'])
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
  })

  it('restarts a preview and keeps its database', async () => {
    const { session, agentTurn } = mentionSession(makeProject({ dbDumpPath: '/uploads/project.sql.gz' }), { tier: 'preview' })
    const turn = agentTurn('restart')
    await startFollowup(turn.id)
    expect(sandbox.ops(session.id)).toContain('start')
    expect(dbVolumes.removed).toEqual([])
    expect(dbVolumes.cloned).toEqual([])
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
    expect(agent.messages.at(-1)).toContain('Knecht restarted the preview you asked for')
  })

  it('starts a stopped preview again with its database', async () => {
    const { session, agentTurn } = mentionSession(makeProject({ dbDumpPath: '/uploads/project.sql.gz' }), { tier: 'preview', envState: 'stopped' })
    const turn = agentTurn('start')
    await startFollowup(turn.id)
    expect(dbVolumes.cloned).toEqual([])
    expect(sandbox.isRunning(session.id)).toBe(true)
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
    expect(agent.messages.at(-1)).toContain('Knecht booted the preview you asked for')
  })

  it('stops a restart, or the start of a stopped preview, when the user cancels the turn', async () => {
    for (const [action, envState] of [['restart', 'up'], ['start', 'stopped']] as const) {
      const { session, agentTurn } = mentionSession(makeProject(), { tier: 'preview', envState })
      sandbox.around = async (event, apply) => {
        const result = await apply()
        if (event.op === 'start') cancelFollowupWork({ sessionId: session.id })
        return result
      }
      const turn = agentTurn(action)
      const before = agent.messages.length
      await startFollowup(turn.id)
      expect(followupRow(turn.id)).toMatchObject({ status: 'failed', error: 'Cancelled' })
      expect(db.select().from(schema.runSteps).where(eq(schema.runSteps.stepId, `agent-${action}-${turn.id}`)).get()).toMatchObject({ status: 'cancelled' })
      expect(getSessionRow(session.id).envState).toBe('stopped')
      expect(agent.messages).toHaveLength(before)
    }
  })

  it('stops the start of a stopped preview a chat message waits for, but not one somebody else asked for', async () => {
    const idle = (envState: 'stopped') => {
      const session = makeSession(makeProject(), { tier: 'preview', envState })
      const run = makeRun(makeProject(), [], { sessionId: session.id, status: 'success' })
      return { session, turn: db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: 'more' }).returning().get() }
    }
    const own = idle('stopped')
    const waiting = idle('stopped')
    sandbox.around = async (event, apply) => {
      const result = await apply()
      if (event.op === 'start') cancelFollowupWork({ sessionId: event.sessionId })
      return result
    }

    await startFollowup(own.turn.id)
    expect(followupRow(own.turn.id)).toMatchObject({ status: 'failed', error: 'Cancelled' })
    expect(getSessionRow(own.session.id).envState).toBe('stopped')

    const byHand = rebootEnv(waiting.session.id)
    await startFollowup(waiting.turn.id)
    await byHand
    expect(followupRow(waiting.turn.id)).toMatchObject({ status: 'failed', error: 'Cancelled' })
    expect(getSessionRow(waiting.session.id).envState).toBe('up')
  })

  it('rebuilds a preview from the dump with the boot commands again', async () => {
    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const project = makeProject({ database: 'mariadb:11.8', dbDumpPath: '/uploads/project.sql.gz', bootCommands: 'composer install' })
    const { session, agentTurn } = mentionSession(project, { tier: 'preview' })
    bootedBefore(project, session.id, 'npm ci')
    const turn = agentTurn('rebuild')
    await startFollowup(turn.id)
    expect(dbVolumes.removed).toEqual([session.id])
    expect(dbVolumes.cloned).toEqual(['knecht-base-1'])
    expect(bootCommands(session.id)).toEqual(['bash -lc composer install', 'bash -lc npm ci'])
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
    expect(db.select().from(schema.runSteps).where(eq(schema.runSteps.stepId, `agent-rebuild-${turn.id}`)).get()).toMatchObject({ status: 'success', params: { commands: 'npm ci' } })
    expect(agent.messages.at(-1)).toContain('Knecht rebuilt the preview you asked for')
  })

  it('lets the agent fix a failed rebuild in a workspace, and the next start boots the lost preview fully', async () => {
    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const project = makeProject({ database: 'mariadb:11.8', dbDumpPath: '/uploads/project.sql.gz', bootCommands: 'composer install' })
    const { session, agentTurn } = mentionSession(project, { tier: 'preview' })
    bootedBefore(project, session.id, 'npm ci')
    sandbox.failing.add('bash -lc composer install')
    const failed = agentTurn('rebuild')
    await startFollowup(failed.id)
    expect(agent.messages.at(-1)).toContain('did not rebuild: \'composer install\' exited with code 1')
    expect(agent.messages.at(-1)).toContain('this turn runs in a workspace')
    expect(workspace.ops(session.id).slice(-2)).toEqual(['up', 'remove'])
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'code', envState: 'stopped', wakeOnVisit: false })

    sandbox.failing.clear()
    dbVolumes.cloned.length = 0
    const retry = agentTurn('start')
    await startFollowup(retry.id)
    expect(dbVolumes.cloned).toEqual(['knecht-base-1'])
    expect(bootCommands(session.id).slice(-2)).toEqual(['bash -lc composer install', 'bash -lc npm ci'])
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'up' })
  })

  it('lets the agent fix a failed restart in a workspace, and a visit does not wake the broken preview', async () => {
    const { session, agentTurn } = mentionSession(makeProject(), { tier: 'preview' })
    sandbox.around = async (event, apply) => {
      if (event.op === 'start') throw new Error('ddev start exited with code 1')
      return apply()
    }
    const turn = agentTurn('restart')
    await startFollowup(turn.id)
    expect(agent.messages.at(-1)).toContain('did not restart: ddev start exited with code 1')
    expect(agent.messages.at(-1)).toContain('this turn runs in a workspace')
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', envState: 'stopped', wakeOnVisit: false })
    expect(followupRow(turn.id).status).toBe('success')
  })

  it('stays off the thread when it continues a dashboard turn', async () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'up', tier: 'code' })
    workspace.running.add(session.id)
    const run = makeRun(project, [], { sessionId: session.id, status: 'success' })
    attachTestObject(session.id, { integration: 'github', kind: 'issue', key: '5' })
    const turn = db.insert(schema.followups).values({ sessionId: session.id, runId: run.id, prompt: '', origin: 'agent', previewAction: 'start' }).returning().get()
    await startFollowup(turn.id)
    expect(github.comments).toHaveLength(0)
    expect(agent.messages.at(-1)).not.toContain('What you wanted to do with it')
  })
})
