import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { readRunLog } from '#server/stores/runs'
import type { Step } from '#shared/utils/workflow'
import { checkoutDirOf } from '../helpers/local-sandbox'
import { attachTestObject, getRun, getSessionRow, getSteps, makeProject, makeRun } from '../helpers/db'

vi.mock('#server/daemon/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#server/daemon/git')>()
  const { fakeCheckout } = await import('../helpers/local-sandbox')
  return { ...actual, prepareSessionCheckout: fakeCheckout }
})
vi.mock('#server/daemon/sandbox', () => ({ startEnvStack: async () => {} }))
vi.mock('#server/daemon/session-sandbox', async () => ({ sessionSandbox: (await import('../helpers/local-sandbox')).sessionSandbox, stopRunProcesses: async () => true }))
vi.mock('#server/daemon/envs', () => ({ markCheckedOut: async () => {}, reviveEnv: async () => {} }))
vi.mock('#server/utils/github-app', () => ({
  getInstallationToken: async () => 'test-token',
  getBotIdentity: async () => ({ name: 'Knecht Test', email: 'test@knecht.works' }),
  createIssueComment: async () => {},
}))
const jiraFetches = vi.hoisted(() => ({ count: 0 }))
vi.mock('#server/integrations/jira/api', async importOriginal => ({
  ...await importOriginal<typeof import('#server/integrations/jira/api')>(),
  getJiraIssueRaw: async (key: string) => {
    jiraFetches.count++
    if (key === 'DOWN-1') throw new Error('Jira is unreachable')
    return { key, fields: { summary: 'Login broken', attachment: [{ id: '10', filename: 'shot.png', mimeType: 'image/png', size: 3 }] } }
  },
  listJiraIssueComments: async () => [],
  downloadJiraAttachment: async () => Buffer.from('png'),
}))
// Nitro's useStorage does not exist in the engine tests.
vi.mock('#server/utils/sandbox-assets', () => ({ readSandboxAsset: async () => Buffer.from('# Knecht sandbox instructions\n') }))

const { startRun, cancelRun } = await import('#server/daemon/runner')
const { startFollowup } = await import('#server/daemon/followups')
const { updateSettings } = await import('#server/utils/settings')
const { encrypt } = await import('#server/utils/crypto')
const { setProjectAiSettings } = await import('#server/stores/project-ai-settings')
const { cancelActiveFollowups, getRunningFollowup, sessionHasActiveFollowup } = await import('#server/stores/followups')
const { closeAllOpencodeServers } = await import('#server/daemon/opencode-server')

afterAll(() => closeAllOpencodeServers())

updateSettings({ aiProvider: 'anthropic', aiModel: 'claude-sonnet-4-5', aiKeyEnc: encrypt('sk-test') })

function itemsOf(followupId: number) {
  return db.select().from(schema.agentItems).where(eq(schema.agentItems.followupId, followupId)).orderBy(schema.agentItems.seq).all()
}

async function runAi(step: Partial<Extract<Step, { type: 'ai' }>>, project = makeProject()) {
  const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'do the thing', ...step }])
  await startRun(run.id, project)
  return { run: getRun(run.id), step: getSteps(run.id)[0]!, project }
}

describe('ai step over opencode serve', () => {
  it('returns the agent\'s last message and logs one line per tool call, never the tool output', async () => {
    const { run, step } = await runAi({})
    expect(run.status).toBe('success')
    expect(step.outputs).toEqual({ text: 'Hello from stub (fresh)' })
    const log = readRunLog(run.id, 0).text
    expect(log).toContain('read: Read AGENTS.md')
    expect(log).toContain('run: npm test')
    expect(log).toContain('Thinking about it.')
    expect(log).not.toContain('secret file contents')
  })

  it('writes the agent config the sandbox reads: model and open permissions', async () => {
    const { run } = await runAi({})
    const config = JSON.parse(await import('node:fs/promises').then(fs => fs.readFile(`${checkoutDirOf(run.id)}/.knecht/opencode/opencode.json`, 'utf8')))
    expect(config).toMatchObject({ model: 'anthropic/claude-sonnet-4-5', permission: 'allow' })
  })

  it('installs the global opencode config next to Knecht\'s own, its permissions narrowing Knecht\'s allow', async () => {
    const { replaceAgentConfig } = await import('#server/utils/agent-config')
    replaceAgentConfig([
      ['AGENTS.md', Buffer.from('# Team rules\n')],
      ['opencode.json', Buffer.from('{"model":"x/y","permission":{"bash":{"git push *":"deny"}},"agent":{"reviewer":{"description":"Reviews"}}}')],
      ['skills/review/SKILL.md', Buffer.from('---\ndescription: Review\n---\n')],
    ])
    try {
      const { run } = await runAi({})
      const dir = `${checkoutDirOf(run.id)}/.knecht/opencode`
      expect(readFileSync(`${dir}/AGENTS.md`, 'utf8')).toBe('# Knecht sandbox instructions\n\n# Team rules\n')
      expect(readFileSync(`${dir}/skills/review/SKILL.md`, 'utf8')).toBe('---\ndescription: Review\n---\n')
      expect(JSON.parse(readFileSync(`${dir}/opencode.json`, 'utf8'))).toMatchObject({
        model: 'anthropic/claude-sonnet-4-5',
        permission: { '*': 'allow', 'bash': { 'git push *': 'deny' } },
        agent: { reviewer: { description: 'Reviews' } },
      })
    }
    finally {
      replaceAgentConfig([])
    }
  })

  it('runs on the project\'s own AI connection when it has one', async () => {
    const project = makeProject()
    setProjectAiSettings(project.id, { aiProvider: 'openai', aiRegion: 'eu', aiKeyEnc: encrypt('sk-project'), aiModel: 'gpt-5', aiSubtaskModel: 'gpt-5-mini' })
    const { run } = await runAi({}, project)
    const config = JSON.parse(await import('node:fs/promises').then(fs => fs.readFile(`${checkoutDirOf(run.id)}/.knecht/opencode/opencode.json`, 'utf8')))
    expect(config).toMatchObject({ model: 'openai/gpt-5', small_model: 'openai/gpt-5-mini' })
    expect(readRunLog(run.id, 0).text).toContain('▶ ai (openai/gpt-5)')
  })

  it('answers a permission request with allow', async () => {
    const { step } = await runAi({ prompt: 'ASK_PERMISSION' })
    expect(step.outputs).toEqual({ text: 'permission: allow' })
  })

  it('validates an output contract the agent wrote to the file', async () => {
    const { run, step } = await runAi({ prompt: 'WRITE_OUTPUT {"title":"hi","tags":["a"]}', output: 'title: string\ntags: string[]' })
    expect(step.error).toBeNull()
    expect(run.status).toBe('success')
    expect(step.outputs).toMatchObject({ json: { title: 'hi', tags: ['a'] } })
  })

  it('runs every step of the run in the session\'s one agent session', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'first', prompt: 'one' }, { type: 'ai', id: 'second', prompt: 'two' }])
    await startRun(run.id, project)
    expect(getRun(run.id).status).toBe('success')
    expect(readRunLog(run.id, 0).text).not.toContain('Could not resume')
    expect(getSessionRow(run.sessionId).agentSessionId).toBe('ses_stub_1')
  })

  it('continues the chat\'s agent session and consumes a pending hand-over', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'do the thing' }])
    db.update(schema.sessions).set({ agentSessionId: 'ses_stub_known', agentHandover: 'summary' }).where(eq(schema.sessions.id, run.sessionId)).run()
    await startRun(run.id, project)
    expect(readRunLog(run.id, 0).text).not.toContain('Could not resume')
    expect(getSessionRow(run.sessionId)).toMatchObject({ agentSessionId: 'ses_stub_known', agentHandover: null })
  })

  it('refreshes the session\'s ticket into the checkout before the step', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'do the thing' }])
    attachTestObject(run.sessionId, { integration: 'jira', kind: 'issue', key: 'PROJ-1' })
    await startRun(run.id, project)
    const dir = join(checkoutDirOf(run.sessionId), '.knecht', 'objects', 'PROJ-1')
    expect(readFileSync(join(dir, 'ticket.md'), 'utf8')).toContain('# PROJ-1: Login broken')
    expect(readFileSync(join(dir, 'attachments', 'shot.png'), 'utf8')).toBe('png')
  })

  it('tells the agent every object of the session and the one the run came from', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'ECHO_PROMPT' }])
    attachTestObject(run.sessionId, { integration: 'jira', kind: 'issue', key: 'PROJ-3' })
    const pr = attachTestObject(run.sessionId, { integration: 'github', kind: 'pull_request', key: '57' })
    db.update(schema.runs).set({ objectId: pr.id, actor: { id: 'u1', name: 'octo' } }).where(eq(schema.runs.id, run.id)).run()
    await startRun(run.id, project)
    expect(getSteps(run.id)[0]!.outputs!.text).toContain('This session holds ticket PROJ-3, pull request #57. This task comes from pull request #57, asked by octo. To act on another of them, pass --on <KEY>')
  })

  it('fetches the ticket again only after a webhook reported a change while webhooks arrive', async () => {
    const { jiraConnection } = await import('#server/integrations/jira/credentials')
    const { ticketChanged } = await import('#server/utils/object-freshness')
    const project = makeProject()
    const steps = (prefix: string) => [{ type: 'ai' as const, id: `${prefix}1`, prompt: 'one' }, { type: 'ai' as const, id: `${prefix}2`, prompt: 'two' }]
    const run = makeRun(project, steps('a'))
    attachTestObject(run.sessionId, { integration: 'jira', kind: 'issue', key: 'PROJ-2' })

    jiraFetches.count = 0
    await startRun(run.id, project)
    expect(jiraFetches.count).toBe(2)

    jiraConnection.save({ siteUrl: 'https://acme.atlassian.net', email: 'k@acme.test', apiToken: 't' }, { webhookSecret: 's' })
    jiraConnection.recordDelivery({ ok: true, summary: 'jira:issue_updated PROJ-2' })
    const quiet = makeRun(project, steps('b'), { sessionId: run.sessionId })
    jiraFetches.count = 0
    await startRun(quiet.id, project)
    expect(jiraFetches.count).toBe(0)

    ticketChanged(run.sessionId)
    const changed = makeRun(project, steps('c'), { sessionId: run.sessionId })
    jiraFetches.count = 0
    await startRun(changed.id, project)
    expect(jiraFetches.count).toBe(1)
    jiraConnection.remove()
  })

  it('still runs the step when the ticket cannot be refreshed', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'do the thing' }])
    attachTestObject(run.sessionId, { integration: 'jira', kind: 'issue', key: 'DOWN-1' })
    await startRun(run.id, project)
    expect(getRun(run.id)).toMatchObject({ status: 'success' })
    expect(readRunLog(run.id, 0).text).toContain('Could not refresh ticket DOWN-1: Jira is unreachable')
  })

  it('fails the step when the agent process dies', async () => {
    const { run, step } = await runAi({ prompt: 'EXIT' })
    expect(run.status).toBe('failed')
    expect(step.error).toContain('agent exited with code 3')
  })

  it('names the content filter when the provider refused the response', async () => {
    const { run, step } = await runAi({ prompt: 'REFUSE' })
    expect(run.status).toBe('failed')
    expect(step.error).toContain('content filter blocked the response')
  })

  it('names the output limit when the turn ended on it without text', async () => {
    const { run, step } = await runAi({ prompt: 'OUT_OF_TOKENS' })
    expect(run.status).toBe('failed')
    expect(step.error).toContain('output limit')
  })

  it('cancels a hanging turn through the protocol', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'HANG' }])
    const done = startRun(run.id, project)
    for (let i = 0; i < 100 && !readRunLog(run.id, 0).text.includes('Read AGENTS.md'); i++) await new Promise(r => setTimeout(r, 50))
    expect(cancelRun(run.id)).toBe(true)
    await done
    expect(getRun(run.id).status).toBe('cancelled')
    expect(getSteps(run.id)[0]!.status).toBe('cancelled')
  })
})

describe('an ai step in the chat', () => {
  function workflowTurns(runId: number) {
    return db.select().from(schema.followups).where(eq(schema.followups.runId, runId)).all().filter(f => f.origin === 'workflow')
  }

  it('records the step as a finished turn with the agent\'s transcript, next to its log', async () => {
    const { run } = await runAi({})
    const [turn] = workflowTurns(run.id)
    expect(turn).toMatchObject({ prompt: 'do the thing', status: 'success', freshContext: false })
    const items = itemsOf(turn!.id)
    expect(items.filter(i => i.type === 'message').at(-1)!.text).toBe('Hello from stub (fresh)')
    expect(items.some(i => i.type === 'tool' && i.text.includes('npm test'))).toBe(true)
    expect(readRunLog(run.id, 0).text).toContain('run: npm test')
  })

  it('marks a step with its own conversation', async () => {
    const { run } = await runAi({ freshContext: true })
    expect(workflowTurns(run.id)).toMatchObject([{ freshContext: true, status: 'success' }])
  })

  it('fails the turn with the step', async () => {
    const { run } = await runAi({ prompt: 'EXIT' })
    const [turn] = workflowTurns(run.id)
    expect(turn!.status).toBe('failed')
    expect(turn!.error).toContain('agent exited with code 3')
  })

  it('ends the turn as cancelled with its run', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'HANG' }])
    const done = startRun(run.id, project)
    for (let i = 0; i < 100 && !readRunLog(run.id, 0).text.includes('Read AGENTS.md'); i++) await new Promise(r => setTimeout(r, 50))
    cancelRun(run.id)
    await done
    expect(workflowTurns(run.id)).toMatchObject([{ status: 'failed', error: 'Cancelled' }])
  })

  it('keeps each schema retry reply as its own message in order', async () => {
    const { run } = await runAi({ prompt: 'do the thing', output: 'title: string' })
    const [turn] = workflowTurns(run.id)
    expect(turn!.status).toBe('failed')
    const relevant = itemsOf(turn!.id).filter(i => i.type === 'message' || (i.type === 'notice' && i.text.includes('did not match the schema')))
    expect(relevant.map(i => i.type)).toEqual(['message', 'message', 'notice', 'message', 'message', 'notice', 'message', 'message', 'notice'])
  })

  it('records a step timeout as a timeout instead of cancelled', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'HANG', timeoutSeconds: 1 }])
    await startRun(run.id, project)
    await vi.waitFor(() => expect(workflowTurns(run.id)).toMatchObject([{ status: 'failed', error: 'Step timed out after 1s' }]))
  })

  it('stays separate from follow-up queries and cancellation while running', async () => {
    const project = makeProject()
    const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'HANG' }])
    const done = startRun(run.id, project)
    for (let i = 0; i < 100 && !readRunLog(run.id, 0).text.includes('Read AGENTS.md'); i++) await new Promise(r => setTimeout(r, 50))
    expect(workflowTurns(run.id)[0]!.status).toBe('running')
    expect(getRunningFollowup(run.sessionId)).toBeUndefined()
    expect(sessionHasActiveFollowup(run.sessionId)).toBe(false)
    expect(cancelActiveFollowups({ sessionId: run.sessionId })).toEqual([])
    expect(workflowTurns(run.id)[0]!.status).toBe('running')
    cancelRun(run.id)
    await done
  })
})

describe('a workflow with its own conversation', () => {
  function freshRun(project = makeProject(), sessionId?: number) {
    return makeRun(project, [{ type: 'ai', id: 'review', prompt: 'review it', freshContext: true }], sessionId ? { sessionId } : {})
  }

  it('leaves the session\'s conversation and hand-over alone', async () => {
    const project = makeProject()
    const run = freshRun(project)
    db.update(schema.sessions).set({ agentSessionId: 'ses_stub_known', agentHandover: 'summary' }).where(eq(schema.sessions.id, run.sessionId)).run()
    await startRun(run.id, project)
    expect(getRun(run.id).status).toBe('success')
    expect(getSessionRow(run.sessionId)).toMatchObject({ agentSessionId: 'ses_stub_known', agentHandover: 'summary' })
  })

  it('hands what it found to the session\'s next turn, once', async () => {
    const project = makeProject()
    const run = freshRun(project)
    await startRun(run.id, project)
    expect(getSessionRow(run.sessionId).agentNotes).toContain('Hello from stub (fresh)')

    const followup = (prompt: string) => db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt }).returning().get()
    const first = followup('SAW_NOTES')
    await startFollowup(first.id)
    expect(itemsOf(first.id).find(i => i.type === 'message')!.text).toBe('notes: yes')
    expect(getSessionRow(run.sessionId).agentNotes).toBeNull()

    const second = followup('SAW_NOTES')
    await startFollowup(second.id)
    expect(itemsOf(second.id).find(i => i.type === 'message')!.text).toBe('notes: no')
  })

  it('lets the workflow\'s other ai steps continue the session\'s conversation', async () => {
    const project = makeProject()
    const run = makeRun(project, [
      { type: 'ai', id: 'review', prompt: 'review it', freshContext: true },
      { type: 'ai', id: 'fix', prompt: 'SAW_NOTES' },
    ])
    await startRun(run.id, project)
    expect(getSteps(run.id)[1]!.outputs).toEqual({ text: 'notes: yes' })
    expect(getSessionRow(run.sessionId).agentSessionId).toMatch(/^ses_stub_/)
  })

  it('hands it to the next workflow in the session\'s conversation too', async () => {
    const project = makeProject()
    const fresh = freshRun(project)
    await startRun(fresh.id, project)
    const next = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'SAW_NOTES' }], { sessionId: fresh.sessionId })
    await startRun(next.id, project)
    expect(getSteps(next.id)[0]!.outputs).toEqual({ text: 'notes: yes' })
    expect(getSessionRow(fresh.sessionId).agentNotes).toBeNull()
  })
})

describe('follow-ups over opencode serve', () => {
  it('resumes the workflow\'s agent session in the chat', async () => {
    const { run } = await runAi({})
    const sessionId = run.sessionId
    const session = () => db.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId)).get()!
    expect(session().agentSessionId).toBe('ses_stub_1')
    const followup = (prompt: string) => db.insert(schema.followups).values({ sessionId, runId: run.id, prompt }).returning().get()

    await startFollowup(followup('first').id)
    expect(session().agentSessionId).toMatch(/^ses_stub_/)

    db.update(schema.sessions).set({ agentSessionId: 'ses_stub_known' }).where(eq(schema.sessions.id, sessionId)).run()
    const second = followup('second LOADED')
    await startFollowup(second.id)
    expect(itemsOf(second.id).filter(i => i.type === 'message').at(-1)!.text).toBe('Hello from stub (loaded)')
    expect(session().agentSessionId).toBe('ses_stub_known')
    // The chat has its own transcript: nothing of it lands in the run log or as a step row.
    expect(getSteps(run.id).filter(s => s.origin === 'followup')).toHaveLength(0)
    expect(readRunLog(run.id, 0).text).not.toContain('Hello from stub (loaded)')
  })

  it('switches a resumed session to the turn\'s model override', async () => {
    const { run } = await runAi({})
    db.update(schema.sessions).set({ agentSessionId: 'ses_stub_known' }).where(eq(schema.sessions.id, run.sessionId)).run()
    const plain = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'WHICH_MODEL' }).returning().get()
    await startFollowup(plain.id)
    expect(itemsOf(plain.id).find(i => i.type === 'message')!.text).toBe('model: anthropic/claude-sonnet-4-5')

    const override = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'WHICH_MODEL', model: 'claude-opus-4-6' }).returning().get()
    await startFollowup(override.id)
    expect(itemsOf(override.id).find(i => i.type === 'message')!.text).toBe('model: anthropic/claude-opus-4-6')
  })

  it('stores the turn as transcript items: messages, tool calls with capped output, usage', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'hello' }).returning().get()
    await startFollowup(followup.id)
    const items = itemsOf(followup.id)
    expect(items.map(i => [i.type, i.text])).toEqual([
      ['tool', 'Read AGENTS.md'],
      ['message', 'Thinking about it.'],
      ['tool', 'npm test'],
      ['message', 'Hello from stub (fresh)'],
      ['usage', ''],
    ])
    expect(items[0]).toMatchObject({ kind: 'read', status: 'completed', output: 'secret file contents', sessionId: run.sessionId })
    expect(items[2]).toMatchObject({ kind: 'execute', status: 'completed', diff: { path: 'package.json', oldText: 'a', newText: 'b' } })
    expect(items[4]).toMatchObject({ tokens: { used: 1300, size: 200000 }, cost: 0.05 })
    expect(items.map(i => i.seq)).toEqual([0, 1, 2, 3, 4])
  })

  it('falls back to the last step\'s tokens, not the session total, when context usage is unavailable', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'NO_CONTEXT_USAGE' }).returning().get()
    await startFollowup(followup.id)
    expect(itemsOf(followup.id).find(i => i.type === 'usage')).toMatchObject({ tokens: { used: 1200, size: 200000 } })
  })

  it('pushes every item to the session stream as it is written', async () => {
    const { onLive } = await import('#server/utils/live')
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'hello' }).returning().get()
    const seen: string[] = []
    const off = onLive(run.sessionId, (e) => {
      if (e.type === 'item') seen.push(`${e.item.type}:${e.item.text}`)
      else if (e.type === 'followup') seen.push(`followup:${e.followup.status}`)
    })
    await startFollowup(followup.id)
    off()
    expect(seen[0]).toBe('followup:running')
    expect(seen.at(-1)).toBe('followup:success')
    expect(seen).toContain('message:Hello from ')
    expect(seen).toContain('message:Hello from stub (fresh)')
  })

  it('/compact summarizes silently and seeds the next turn\'s fresh session with it', async () => {
    const { run } = await runAi({})
    const session = () => db.select().from(schema.sessions).where(eq(schema.sessions.id, run.sessionId)).get()!
    db.update(schema.sessions).set({ agentSessionId: 'ses_stub_known' }).where(eq(schema.sessions.id, run.sessionId)).run()
    const compact = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: '/compact' }).returning().get()
    await startFollowup(compact.id)
    expect(itemsOf(compact.id).map(i => i.type)).toEqual(['divider'])
    expect(session().agentSessionId).toBeNull()
    expect(session().agentHandover).toBe('Hello from stub (fresh)')
    expect(db.select().from(schema.followups).where(eq(schema.followups.id, compact.id)).get()!.status).toBe('success')

    const next = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'go on' }).returning().get()
    await startFollowup(next.id)
    expect(session().agentSessionId).toMatch(/^ses_stub_\d+$/)
    expect(session().agentHandover).toBeNull()
  })

  it('/compact keeps the conversation when the provider refuses its hand-over', async () => {
    const { run } = await runAi({})
    const session = () => db.select().from(schema.sessions).where(eq(schema.sessions.id, run.sessionId)).get()!
    db.update(schema.sessions).set({ agentSessionId: 'ses_stub_refusing' }).where(eq(schema.sessions.id, run.sessionId)).run()
    const compact = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: '/compact' }).returning().get()
    await startFollowup(compact.id)
    const row = db.select().from(schema.followups).where(eq(schema.followups.id, compact.id)).get()!
    expect(row.status).toBe('failed')
    expect(row.error).toContain('content filter blocked the response')
    expect(row.error).toContain('The conversation is kept')
    expect(session().agentSessionId).toBe('ses_stub_refusing')
  })

  it('continues the seq of a follow-up when a sink is reopened for it', async () => {
    const { transcriptSink } = await import('#server/utils/agent-items')
    const { notice } = await import('#server/daemon/agent')
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'hello' }).returning().get()
    await startFollowup(followup.id)
    transcriptSink(run.sessionId, followup.id).item(notice('posted late'))
    expect(itemsOf(followup.id).at(-1)).toMatchObject({ type: 'notice', text: 'posted late', seq: 5 })
  })

  it('shows a knecht-preview call as a preview request, not as a shell command', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'PREVIEW_REQUEST' }).returning().get()
    await startFollowup(followup.id)
    expect(itemsOf(followup.id).find(i => i.kind === 'preview')).toMatchObject({ type: 'tool', text: 'Asked for the preview', status: 'completed' })
    expect(itemsOf(followup.id).some(i => i.text.includes('knecht-preview'))).toBe(false)
  })

  it('names a file once when the title already is its path', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'READ_PATH' }).returning().get()
    await startFollowup(followup.id)
    expect(itemsOf(followup.id).some(i => i.kind === 'read' && i.text === 'README.md')).toBe(true)
  })

  it('caps a tool output at 4 KB', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'BIG_OUTPUT' }).returning().get()
    await startFollowup(followup.id)
    const tool = itemsOf(followup.id).find(i => i.text === 'cat big.log')!
    expect(tool.output!.length).toBeLessThan(4200)
    expect(tool.output).toContain('more characters not kept')
  })

  it('shows a tool call whose result is only metadata without output, and takes the text from its content', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SILENT_COMMAND' }).returning().get()
    await startFollowup(followup.id)
    expect(itemsOf(followup.id).find(i => i.text === 'git add -A')).toMatchObject({ status: 'completed', output: null })
    expect(itemsOf(followup.id).find(i => i.text === 'echo hi')).toMatchObject({ output: 'hi\n' })
  })

  it('names the MCP tools an execute call runs instead of "execute"', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'MCP_CODE' }).returning().get()
    await startFollowup(followup.id)
    const tools = itemsOf(followup.id).filter(i => i.kind === 'other').map(i => i.text)
    expect(tools).toEqual(['knecht-browser: browser_navigate, browser_take_screenshot; context7: resolve-library-id', 'execute'])
  })

  it('starts a new chat session when the agent no longer knows the stored one', async () => {
    const { run } = await runAi({})
    db.update(schema.sessions).set({ agentSessionId: 'ses_gone' }).where(eq(schema.sessions.id, run.sessionId)).run()
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'hello' }).returning().get()
    await startFollowup(followup.id)
    const session = db.select().from(schema.sessions).where(eq(schema.sessions.id, run.sessionId)).get()!
    expect(session.agentSessionId).toMatch(/^ses_stub_/)
    expect(itemsOf(followup.id)[0]).toMatchObject({ type: 'notice', text: expect.stringContaining('Could not resume the agent session') })
  })

  it('does not hang when a background shell outlives the turn', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'BACKGROUND_SHELL' }).returning().get()
    await startFollowup(followup.id)
    expect(itemsOf(followup.id).find(i => i.type === 'message')?.text).toBe('Dev server started in background.')
  })

  it('waits for background subagents and links child tools to the parent subagent card', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SLOW_SUBAGENT' }).returning().get()
    await startFollowup(followup.id)
    const items = itemsOf(followup.id)
    const subagent = items.find(i => i.type === 'tool' && i.kind === 'subagent')
    const child = items.find(i => i.type === 'tool' && i.text === 'git diff')
    expect(subagent).toMatchObject({ status: 'completed', output: 'No issues found.' })
    expect(child).toMatchObject({
      kind: 'execute',
      status: 'completed',
      output: 'diff --git a/x b/x',
    })
    expect(typeof subagent?.subagentId).toBe('string')
    expect(child?.parentSubagentId).toBe(subagent?.subagentId)
    expect(items.filter(i => i.type === 'message').at(-1)?.text).toBe('Review complete: looks good.')
  })

  it('runs a registered custom /command natively via opencode serve with synthetic context', async () => {
    const { replaceAgentConfig } = await import('#server/utils/agent-config')
    replaceAgentConfig([
      ['commands/review.md', Buffer.from('---\ndescription: Review\n---\nReview $ARGUMENTS\n')],
    ])
    try {
      const { run } = await runAi({})
      const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: '/review src/auth.ts' }).returning().get()
      await startFollowup(followup.id)
      expect(itemsOf(followup.id).find(i => i.type === 'message')?.text).toBe('command: /review args=src/auth.ts context=yes')
    }
    finally {
      replaceAgentConfig([])
    }
  })

  it('shows a command that runs as a subtask as a subagent card with its tools nested', async () => {
    const { replaceAgentConfig } = await import('#server/utils/agent-config')
    replaceAgentConfig([
      ['commands/audit.md', Buffer.from('---\ndescription: Audit\nagent: reviewer\n---\nAudit the changes\n')],
    ])
    try {
      const { run } = await runAi({})
      const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: '/audit' }).returning().get()
      await startFollowup(followup.id)
      const items = itemsOf(followup.id)
      const subagent = items.find(i => i.type === 'tool' && i.kind === 'subagent')
      const child = items.find(i => i.type === 'tool' && i.kind === 'execute')
      expect(subagent).toMatchObject({ text: 'Audit the changes', status: 'completed', output: 'Audit: no findings.' })
      expect((subagent?.input as Record<string, unknown>).agent).toBe('reviewer')
      expect(typeof subagent?.subagentId).toBe('string')
      expect(child?.parentSubagentId).toBe(subagent?.subagentId)
    }
    finally {
      replaceAgentConfig([])
    }
  })

  it('shows auto-compaction, retry notices, and readable provider errors from response bodies', async () => {
    const { run } = await runAi({})
    const compactTurn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'AUTO_COMPACT' }).returning().get()
    await startFollowup(compactTurn.id)
    expect(itemsOf(compactTurn.id).find(i => i.type === 'tool' && i.text === 'Compacted conversation')).toMatchObject({
      kind: 'think',
      status: 'completed',
      output: 'Summarized earlier messages.',
    })

    const retryTurn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'RATE_LIMIT_RETRY' }).returning().get()
    await startFollowup(retryTurn.id)
    expect(itemsOf(retryTurn.id).find(i => i.type === 'notice')?.text).toBe('Retrying in 5s (attempt 2): Rate limit exceeded (HTTP 429)')

    const errorTurn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'PROVIDER_ERROR_BODY' }).returning().get()
    await startFollowup(errorTurn.id)
    const failed = db.select().from(schema.followups).where(eq(schema.followups.id, errorTurn.id)).get()!
    expect(failed.status).toBe('failed')
    expect(failed.error).toBe('Quota exhausted (HTTP 429)')
  })

  it('reuses a warm opencode serve across consecutive turns and rotates it when config changes', async () => {
    const { replaceAgentConfig } = await import('#server/utils/agent-config')
    const { projectMemoryDir } = await import('#server/utils/agent-memory')
    const { run } = await runAi({})
    const f1 = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
    await startFollowup(f1.id)
    const pid1 = itemsOf(f1.id).find(i => i.type === 'message')?.text

    mkdirSync(projectMemoryDir(run.projectId), { recursive: true })
    writeFileSync(join(projectMemoryDir(run.projectId), 'MEMORY.md'), '- learned between turns\n')

    const f2 = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
    await startFollowup(f2.id)
    const pid2 = itemsOf(f2.id).find(i => i.type === 'message')?.text
    expect(pid2).toBe(pid1)

    // Adding a project skill (or command/plugin/opencode.jsonc) in the checkout rotates the warm server so opencode loads it.
    const { sessionCheckoutDir } = await import('#server/utils/storage')
    mkdirSync(join(sessionCheckoutDir(run.sessionId), '.opencode/skills/deploy'), { recursive: true })
    writeFileSync(join(sessionCheckoutDir(run.sessionId), '.opencode/skills/deploy/SKILL.md'), '---\ndescription: Deploy\n---\nDeploy steps\n')
    const fProj = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
    await startFollowup(fProj.id)
    const pidProj = itemsOf(fProj.id).find(i => i.type === 'message')?.text
    expect(pidProj).not.toBe(pid1)

    replaceAgentConfig([['AGENTS.md', Buffer.from('# Changed rules\n')]])
    let pid3: string | undefined
    try {
      const f3 = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
      await startFollowup(f3.id)
      pid3 = itemsOf(f3.id).find(i => i.type === 'message')?.text
      expect(pid3).not.toBe(pidProj)

      // A workflow run carries a KNECHT_RUN process tag, so it rotates instead of borrowing an untagged follow-up server.
      const nextRun = await runAi({ projectId: run.projectId, sessionId: run.sessionId, prompt: 'SERVER_PID' })
      const wfTurn = db.select().from(schema.followups).where(eq(schema.followups.runId, nextRun.run.id)).get()!
      const wfPid = itemsOf(wfTurn.id).find(i => i.type === 'message')?.text
      expect(wfPid).not.toBe(pid3)
    }
    finally {
      replaceAgentConfig([])
    }
  })

  it('steers an actively running turn live via delivery=steer', async () => {
    const { steerActiveSession } = await import('#server/daemon/opencode-server')
    const { run } = await runAi({})
    const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'STEERABLE' }).returning().get()
    const done = startFollowup(turn.id)
    await vi.waitFor(() => expect(itemsOf(turn.id).some(i => i.type === 'tool' && i.text === 'sleep 1')).toBe(true))
    expect(await steerActiveSession(run.sessionId, 'focus on tests', 'bob')).toBe(true)
    await done
    const items = itemsOf(turn.id)
    expect(items.find(i => i.type === 'steer' && i.text === 'focus on tests')).toMatchObject({
      input: { requestedBy: 'bob' },
    })
    expect(items.find(i => i.type === 'message')?.text).toBe('steered: focus on tests')
  })

  it('recovers the reply if the SSE stream drops mid-turn and reconnects', async () => {
    const { run } = await runAi({})
    const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'DROP_SSE' }).returning().get()
    await startFollowup(turn.id)
    expect(itemsOf(turn.id).find(i => i.type === 'message')?.text).toBe('Recovered after SSE drop.')
  })

  it('retries the active-session check after a reconnect before recovering the reply', async () => {
    const { run } = await runAi({})
    const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'DROP_SSE NO_ACTIVE' }).returning().get()
    await startFollowup(turn.id)
    expect(itemsOf(turn.id).find(i => i.type === 'message')?.text).toBe('Recovered after SSE drop.')
  })

  it('fails the turn and destroys the pooled server when the active-session check keeps failing', async () => {
    const { run } = await runAi({})
    const before = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
    await startFollowup(before.id)
    const pidBefore = itemsOf(before.id).find(i => i.type === 'message')?.text

    const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'DROP_SSE NO_ACTIVE_EVER' }).returning().get()
    await startFollowup(turn.id)
    const row = db.select().from(schema.followups).where(eq(schema.followups.id, turn.id)).get()!
    expect(row.status).toBe('failed')
    expect(row.error).toContain('Lost track of the agent')
    expect(itemsOf(turn.id).some(i => i.type === 'message')).toBe(false)

    // The unhealthy server must not be returned to the pool for the next turn.
    const after = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
    await startFollowup(after.id)
    const pidAfter = itemsOf(after.id).find(i => i.type === 'message')?.text
    expect(pidAfter).not.toBe(pidBefore)
  })

  it('never misattributes an older turn\'s reply when recovering after an SSE drop', async () => {
    const { run } = await runAi({})
    // Seed a previous assistant message on the warm server so latestMessageId captures it before the second turn.
    const first = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'DROP_SSE' }).returning().get()
    await startFollowup(first.id)
    expect(itemsOf(first.id).find(i => i.type === 'message')?.text).toBe('Recovered after SSE drop.')

    // Second turn drops SSE and ends without producing any new assistant message; only m_recovered exists before it.
    const second = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'DROP_SSE_NO_REPLY' }).returning().get()
    await startFollowup(second.id)
    const row = db.select().from(schema.followups).where(eq(schema.followups.id, second.id)).get()!
    expect(row.status).toBe('failed')
    expect(row.error).toContain('the agent produced no output')
  })
})
