import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { parse } from 'yaml'
import { db, schema } from '#server/db'
import { readRunLog } from '#server/stores/runs'
import type { Step } from '#shared/utils/workflow'
import { checkoutDirOf } from '../helpers/local-sandbox'
import { withMcpServer } from '../helpers/mcp-server'
import { attachTestObject, getRun, getSessionRow, getSteps, makeProject, makeRun } from '../helpers/db'

vi.mock('#server/daemon/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#server/daemon/git')>()
  const { fakeCheckout } = await import('../helpers/local-sandbox')
  return { ...actual, prepareSessionCheckout: fakeCheckout }
})
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/session-sandbox', async () => ({ sessionSandbox: (await import('../helpers/local-sandbox')).sessionSandbox, stopRunProcesses: async () => true }))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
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
const { cancelFollowupWork, startFollowup } = await import('#server/daemon/followups')
const { updateSettings } = await import('#server/utils/settings')
const { encrypt } = await import('#server/utils/crypto')
const { setProjectAiSettings } = await import('#server/stores/project-ai-settings')
const { cancelActiveFollowups, getRunningFollowup, sessionHasActiveFollowup } = await import('#server/stores/followups')
const { closeAllOpencodeServers } = await import('#server/daemon/opencode-server')
const { getProject, updateProjectConfig } = await import('#server/stores/projects')

afterAll(() => closeAllOpencodeServers())

updateSettings({ aiProvider: 'anthropic', aiModel: 'claude-sonnet-4-5', aiKeyEnc: encrypt('sk-test') })

function itemsOf(followupId: number) {
  return db.select().from(schema.agentItems).where(eq(schema.agentItems.followupId, followupId)).orderBy(schema.agentItems.seq).all()
}

async function runAi(step: Partial<Extract<Step, { type: 'ai' }>>, project = makeProject(), overrides: Parameters<typeof makeRun>[2] = {}) {
  const run = makeRun(project, [{ type: 'ai', id: 'agent', prompt: 'do the thing', ...step }], overrides)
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
      expect(readFileSync(`${dir}/AGENTS.md`, 'utf8')).toMatch(/^# Knecht sandbox instructions\n[^]*\n\n# Team rules\n$/)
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

  it('hands every Knecht to the agent as a subagent with its instructions', async () => {
    const { createKnecht, deleteKnecht } = await import('#server/stores/knechte')
    const { id } = createKnecht({ name: 'auditor', description: 'Audits: risky changes', instructions: 'Read the diff first.' })
    try {
      const { run } = await runAi({})
      const file = readFileSync(`${checkoutDirOf(run.id)}/.knecht/opencode/agents/auditor.md`, 'utf8')
      const [, frontmatter, body] = /^---\n([\s\S]+?)\n---\n([\s\S]*)$/.exec(file)!
      expect(parse(frontmatter!)).toEqual({ description: 'Audits: risky changes', mode: 'subagent' })
      expect(body!.trim()).toMatch(/^Read the diff first\.\n/)
    }
    finally {
      deleteKnecht(id)
    }
  })

  it('tells the agent only about the subagents whose memory it can change', async () => {
    const { createKnecht, deleteKnecht } = await import('#server/stores/knechte')
    const rules = async () => {
      const { run } = await runAi({})
      return readFileSync(`${checkoutDirOf(run.id)}/.knecht/opencode/AGENTS.md`, 'utf8')
    }
    const byHand = createKnecht({ name: 'byhand', description: 'x', instructions: 'x', autoMemory: false })
    try {
      expect(await rules()).not.toContain('knecht-subagent-memory')
      const learning = createKnecht({ name: 'learning', description: 'x', instructions: 'x' })
      try {
        const text = await rules()
        expect(text).toContain('`learning`')
        expect(text).not.toContain('byhand')
      }
      finally {
        deleteKnecht(learning.id)
      }
    }
    finally {
      deleteKnecht(byHand.id)
    }
  })

  describe('that names what the agent config offers', () => {
    beforeAll(async () => {
      const { replaceAgentConfig } = await import('#server/utils/agent-config')
      replaceAgentConfig([
        ['commands/deploy.md', Buffer.from('---\ndescription: Deploy\n---\nDeploy $ARGUMENTS\n')],
        ['skills/changelog/SKILL.md', Buffer.from('---\ndescription: Write a changelog\n---\n')],
      ])
    })
    afterAll(async () => (await import('#server/utils/agent-config')).replaceAgentConfig([]))

    const replyTo = async (origin: 'workflow' | 'dashboard' | 'mention', prompt: string) => {
      if (origin === 'workflow') return ((await runAi({ prompt })).step.outputs as { text: string }).text
      const { run } = await runAi({})
      const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt, origin }).returning().get()
      await startFollowup(followup.id)
      return itemsOf(followup.id).filter(i => i.type === 'message').at(-1)!.text
    }

    it.each(['workflow', 'dashboard', 'mention'] as const)('reads a prompt the same way from a %s', async (origin) => {
      expect(await replyTo(origin, '/deploy staging')).toContain('command: /deploy args=staging ')
      expect(await replyTo(origin, 'ECHO_PROMPT /deploy')).not.toContain('command:')
      expect(await replyTo(origin, 'ECHO_PROMPT with /changelog')).toContain('the skill `changelog`')
    })

    it('runs a command with its filled in arguments and keeps the rest out of them', async () => {
      const { step } = await runAi({ prompt: '/deploy {{ inputs.title }} with /changelog' }, undefined, { inputs: { title: 'staging' } })
      expect(step.outputs).toEqual({ text: 'command: /deploy args=staging with /changelog context=yes' })
    })

    it('still asks a command for the step\'s output format', async () => {
      const { step } = await runAi({ prompt: '/deploy WRITE_OUTPUT {"title":"hi"}', output: 'title: string' })
      expect(step.outputs).toMatchObject({ json: { title: 'hi' } })
    })

    it('runs no command that only the text of a variable names', async () => {
      const { step } = await runAi({ prompt: '{{ inputs.body }}' }, undefined, { inputs: { body: '/deploy production' } })
      expect(step.outputs).toEqual({ text: 'Hello from stub (fresh)' })
    })

    it('tells the agent to load the skills the prompt names', async () => {
      const named = await runAi({ prompt: 'ECHO_PROMPT then /changelog' })
      expect((named.step.outputs as { text: string }).text).toMatch(/then \/changelog\n\n.*the skill `changelog`/)
      const unnamed = await runAi({ prompt: 'ECHO_PROMPT then /unknown' })
      expect((unnamed.step.outputs as { text: string }).text).toMatch(/then \/unknown$/)
    })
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
    expect(cancelActiveFollowups({ sessionId: run.sessionId })).toEqual({ followupIds: [], runIds: [] })
    expect(workflowTurns(run.id)[0]!.status).toBe('running')
    cancelRun(run.id)
    await done
  })
})

describe('a workflow with its own conversation', () => {
  function freshRun(project = makeProject(), sessionId?: number) {
    return makeRun(project, [{ type: 'ai', id: 'review', prompt: 'review it', freshContext: true }], sessionId ? { sessionId } : {})
  }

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
  it('falls back to the last step\'s tokens, not the session total, when context usage is unavailable', async () => {
    const { run } = await runAi({})
    const followup = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'NO_CONTEXT_USAGE' }).returning().get()
    await startFollowup(followup.id)
    expect(itemsOf(followup.id).find(i => i.type === 'usage')).toMatchObject({ tokens: { used: 1200, size: 200000 } })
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

  it('keeps the agent warm when its config changes, and the next turn already follows the new one', async () => {
    const { replaceAgentConfig } = await import('#server/utils/agent-config')
    const { sessionCheckoutDir } = await import('#server/utils/storage')
    const { createKnecht, deleteKnecht } = await import('#server/stores/knechte')
    const { knechtMemory, projectMemory } = await import('#server/stores/notes')
    const knecht = createKnecht({ name: 'reviewer', description: 'Reviews', instructions: 'Review.' })
    const { run } = await runAi({})
    const ask = async (model?: string) => {
      const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'LOADED_RULES', model }).returning().get()
      await startFollowup(turn.id)
      const text = itemsOf(turn.id).find(i => i.type === 'message')?.text ?? ''
      return { pid: Number(/^pid: (\d+)/.exec(text)?.[1]), rules: text }
    }
    try {
      const { pid } = await ask()
      expect(pid).toBeGreaterThan(0)

      const note = projectMemory.create(run.projectId, { text: 'Learned between turns' })
      const learned = await ask()
      expect(learned.pid).toBe(pid)
      expect(learned.rules).toContain(`- [${note.id}] Learned between turns\n`)
      updateProjectConfig(run.projectId, { autoMemory: false })
      const byHand = await ask()
      expect(byHand.pid).toBe(pid)
      expect(byHand.rules).toContain('Learned between turns')
      expect(byHand.rules).not.toContain('knecht-project-memory')

      knechtMemory.create(knecht.id, { text: 'Customers use Safari 15' })
      expect((await ask()).pid).toBe(pid)
      expect(readFileSync(join(sessionCheckoutDir(run.sessionId), '.knecht/opencode/agents/reviewer.md'), 'utf8')).toMatch(/^- \[\d+\] Customers use Safari 15$/m)

      mkdirSync(join(sessionCheckoutDir(run.sessionId), '.opencode/skills/deploy'), { recursive: true })
      writeFileSync(join(sessionCheckoutDir(run.sessionId), '.opencode/skills/deploy/SKILL.md'), '---\ndescription: Deploy\n---\nDeploy steps\n')
      expect((await ask('claude-opus-4-6')).pid).toBe(pid)

      replaceAgentConfig([['AGENTS.md', Buffer.from('# Changed rules\n')]])
      const changed = await ask()
      expect(changed.pid).toBe(pid)
      expect(changed.rules).toContain('# Changed rules')

      replaceAgentConfig([['AGENTS.md', Buffer.from('# RELOAD_FAILS\n')]])
      const restarted = await ask()
      expect(restarted.pid).not.toBe(pid)
      expect(restarted.rules).toContain('# RELOAD_FAILS')

      // A workflow run carries a KNECHT_RUN process tag, so it rotates instead of borrowing an untagged follow-up server.
      const nextRun = await runAi({ prompt: 'SERVER_PID' }, getProject(run.projectId)!, { sessionId: run.sessionId })
      const wfTurn = db.select().from(schema.followups).where(eq(schema.followups.runId, nextRun.run.id)).get()!
      expect(itemsOf(wfTurn.id).find(i => i.type === 'message')?.text).not.toBe(`pid: ${restarted.pid}`)
    }
    finally {
      replaceAgentConfig([])
      deleteKnecht(knecht.id)
    }
  })

  it.each([
    { ends: 'success', last: 'SERVER_PID' },
    { ends: 'failed', last: 'PROVIDER_ERROR_BODY' },
  ])('shares one agent between the steps of a run, also one with a fresh context, and ends it with the run ($ends)', async ({ ends, last }) => {
    const project = makeProject()
    const run = makeRun(project, ['SERVER_PID', 'SERVER_PID', last].map((prompt, i) => ({ type: 'ai' as const, id: `step${i}`, prompt, freshContext: i === 1 })))
    await startRun(run.id, project)
    expect(getRun(run.id).status).toBe(ends)
    const [first, second] = getSteps(run.id).slice(0, 2).map(step => Number(String((step.outputs as { text: string }).text).replace('pid: ', '')))
    expect(first).toBeGreaterThan(0)
    expect(second).toBe(first)
    expect(() => process.kill(first!, 0)).toThrow('ESRCH')
  })

  it('keeps the agent warm when the same MCP servers answer in another order, and restarts it when one goes away', async () => {
    const { insertMcpServer, updateMcpServer } = await import('#server/stores/mcp-servers')
    const { run } = await runAi({})
    const serverPid = async () => {
      const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
      await startFollowup(turn.id)
      return itemsOf(turn.id).find(i => i.type === 'message')?.text
    }
    await withMcpServer(null, docs => withMcpServer('Bearer key', async (errors) => {
      insertMcpServer({ projectId: run.projectId, name: 'docs', url: docs.url })
      const row = insertMcpServer({ projectId: run.projectId, name: 'errors', url: errors.url, headers: [{ name: 'Authorization', value: null }], secretsEnc: { Authorization: encrypt('Bearer key') } })

      errors.delayMs = 150
      const pid = await serverPid()
      expect(pid).toMatch(/\d/)
      docs.delayMs = 150
      errors.delayMs = 0
      expect(await serverPid()).toBe(pid)

      updateMcpServer(row.id, { secretsEnc: { Authorization: encrypt('Bearer revoked') } })
      expect(await serverPid()).not.toBe(pid)
    }))
  })

  async function stopTurn(run: { id: number, sessionId: number }, prompt: string) {
    const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt }).returning().get()
    const done = startFollowup(turn.id)
    await vi.waitFor(() => expect(itemsOf(turn.id).some(i => i.text === 'sleep 600' || i.text === 'Read AGENTS.md')).toBe(true))
    const stoppedAt = performance.now()
    cancelFollowupWork({ sessionId: run.sessionId })
    await done
    return { items: itemsOf(turn.id), tookMs: performance.now() - stoppedAt }
  }

  async function serverPid(run: { id: number, sessionId: number }) {
    const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'SERVER_PID' }).returning().get()
    await startFollowup(turn.id)
    return Number(itemsOf(turn.id).find(i => i.type === 'message')!.text.replace('pid: ', ''))
  }

  it.each([
    ['while the main agent waits for it', 'ENDLESS_SUBAGENT'],
    ['while the main agent works too', 'ENDLESS_SUBAGENT MAIN_BUSY'],
    ['that opens only after the stop', 'ENDLESS_SUBAGENT OPENS_LATE'],
  ])('ends a subagent %s at once and keeps the conversation', async (_, prompt) => {
    const { run } = await runAi({})
    const pid = await serverPid(run)
    const conversation = getSessionRow(run.sessionId)!.agentSessionId

    const { items, tookMs } = await stopTurn(run, prompt)
    expect(tookMs).toBeLessThan(5_000)
    expect(items.some(i => i.kind === 'subagent')).toBe(true)
    expect(items.filter(i => i.status === 'pending' || i.status === 'in_progress')).toEqual([])
    // Whatever survives here could still edit files or wake the stopped agent.
    expect(() => process.kill(pid, 0)).toThrow()

    expect(await serverPid(run)).not.toBe(pid)
    expect(getSessionRow(run.sessionId)!.agentSessionId).toBe(conversation)
  })

  it('stops an agent that starts only after the stop', async () => {
    const { run } = await runAi({})
    const { items, tookMs } = await stopTurn(run, 'STARTS_LATE')
    expect(tookMs).toBeLessThan(5_000)
    expect(items.filter(i => i.status === 'in_progress')).toEqual([])
  })

  it('keeps the server warm when a turn without subagents is stopped', async () => {
    const { run } = await runAi({})
    const pid = await serverPid(run)
    await stopTurn(run, 'HANG')
    expect(await serverPid(run)).toBe(pid)
  })

  it('steers an actively running turn live via delivery=steer', async () => {
    const { steerActiveSession } = await import('#server/daemon/opencode-server')
    const { run } = await runAi({})
    const turn = db.insert(schema.followups).values({ sessionId: run.sessionId, runId: run.id, prompt: 'STEERABLE' }).returning().get()
    const done = startFollowup(turn.id)
    await vi.waitFor(() => expect(itemsOf(turn.id).some(i => i.type === 'tool' && i.text === 'sleep 1')).toBe(true), { timeout: 10_000 })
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
