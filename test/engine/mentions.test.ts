import { beforeAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Project } from '#server/db/schema'
import { readRunLog } from '#server/stores/runs'
import { attachTestObject, getSessionRow, makeMember, makeProject, makeRun, sessionObjectOf } from '../helpers/db'

const reactions: number[] = []
const comments: { issue: number, body: string }[] = []
vi.mock('#server/utils/github-app', () => ({
  addCommentReaction: async (_o: string, _r: string, id: number) => {
    reactions.push(id)
  },
  createIssueComment: async (_o: string, _r: string, issue: number, body: string) => {
    comments.push({ issue, body })
    return { url: 'https://x/comment' }
  },
}))
vi.mock('#server/daemon/dispatcher', () => ({ dispatchRuns: () => {} }))

const { db, schema } = await import('#server/db')
const { github } = await import('#server/integrations/github')
const { handleMention: handle } = await import('#server/utils/mentions')

function payload(body: string, overrides: Record<string, unknown> = {}) {
  return {
    action: 'created',
    issue: { number: 5, title: 'Broken build', html_url: 'https://x/issues/5' },
    comment: { id: 99, body, user: { login: 'SamuelReichor', type: 'User' } },
    ...overrides,
  }
}

// The GitHub payloads go through the integration's parser, like a real delivery.
async function handleMention(project: Project, body: ReturnType<typeof payload>): Promise<string> {
  const raw = JSON.stringify({ ...body, repository: { id: Number(project.repoId) } })
  const delivery = await github.webhook.parse(raw, name => (name === 'x-github-event' ? 'issue_comment' : undefined))
  return handle(github, delivery!.project, delivery!.comment!)
}

beforeAll(() => {
  db.insert(schema.githubApp).values({
    id: 1,
    appId: '1',
    slug: 'knecht-test',
    clientId: 'c',
    clientSecretEnc: 'x',
    privateKeyEnc: 'x',
  }).run()
  makeMember('samuelreichor')
})

describe('handleMention', () => {
  it('ignores comments that do not mention the app, and non-members', async () => {
    const project = makeProject()
    expect(await handleMention(project, payload('just chatting'))).toContain('no mention')
    expect(await handleMention(project, payload('@knecht-test do it', {
      comment: { id: 1, body: '@knecht-test do it', user: { login: 'stranger', type: 'User' } },
    }))).toContain('not an instance member')
    expect(await handleMention(project, payload('@knecht-test hi', {
      comment: { id: 1, body: '@knecht-test hi', user: { login: 'other[bot]', type: 'Bot' } },
    }))).toContain('by Knecht itself')
  })

  it('answers to the fixed @knecht-works handle as well as the instance slug', async () => {
    const project = makeProject()
    expect(await handleMention(project, payload('@knecht-works please fix'))).toContain('queued')
    expect(await handleMention(project, payload('@Knecht-Works please fix'))).toContain('queued')
    expect(await handleMention(project, payload('@knecht-worksy please fix'))).toContain('no mention')
  })

  function bootRun(project: Project) {
    return db.select().from(schema.runs).where(eq(schema.runs.projectId, project.id)).all().find(r => r.kind === 'workflow')!
  }

  it('only checks out the code when the project has no boot commands', async () => {
    const project = makeProject()
    expect(await handleMention(project, payload('@knecht-test please fix'))).toContain('queued setup run')
    expect(bootRun(project)).toMatchObject({ workflow: 'Checkout', steps: [] })
  })

  it('only checks out the code when mentions should not boot a preview', async () => {
    const project = makeProject({ bootCommands: 'npm ci', mentionPreview: false })
    expect(await handleMention(project, payload('@knecht-test please fix'))).toContain('queued setup run')
    expect(bootRun(project)).toMatchObject({ workflow: 'Checkout', steps: [] })
  })

  it('boots a preview run and queues the mention as its own run + follow-up', async () => {
    const project = makeProject({ bootCommands: 'npm ci' })
    reactions.length = 0

    const outcome = await handleMention(project, payload('@Knecht-Test check the login page'))
    expect(outcome).toContain('queued setup run')
    expect(reactions).toEqual([99])

    const runs = db.select().from(schema.runs).where(eq(schema.runs.projectId, project.id)).all()
    expect(runs).toHaveLength(2)
    const [setupRun, mentionRun] = runs as [typeof runs[0], typeof runs[0]]
    expect(setupRun).toMatchObject({ workflow: 'Boot preview', workflowId: null, steps: [{ type: 'ddev-start', id: 'mention-preview' }] })
    expect(setupRun.kind).toBe('workflow')
    expect(mentionRun.kind).toBe('mention')
    expect(mentionRun.trigger).toBe('mention')
    const session = getSessionRow(setupRun.sessionId)
    expect(sessionObjectOf(session.id)).toMatchObject({ objectIntegration: 'github', objectKind: 'issue', objectKey: '5' })

    const followup = db.select().from(schema.followups).where(eq(schema.followups.sessionId, session.id)).get()!
    expect(followup.runId).toBe(mentionRun.id)
    expect(followup.origin).toBe('mention')
    expect(followup.prompt).toContain('check the login page')
    expect(followup.requestedBy).toBe('samuelreichor')
  })

  function makeWorkflow(publishedAt: Date | null) {
    return db.insert(schema.workflows).values({
      name: `seed-${Math.random().toString(36).slice(2, 8)}`,
      steps: [{ type: 'bash', id: 'seed', command: 'npm run seed' }],
      publishedAt,
    }).returning().get()
  }

  it('runs the setup workflow after booting the preview', async () => {
    const workflow = makeWorkflow(new Date())
    const project = makeProject({ bootCommands: 'npm ci', starterWorkflowId: workflow.id })
    await handleMention(project, payload('@knecht-test please fix'))
    expect(bootRun(project)).toMatchObject({
      workflow: workflow.name,
      workflowId: workflow.id,
      steps: [{ type: 'ddev-start', id: 'mention-preview' }, { type: 'bash', id: 'seed' }],
    })
  })

  it('skips an unpublished setup workflow and says so in the run log', async () => {
    const workflow = makeWorkflow(null)
    const project = makeProject({ starterWorkflowId: workflow.id })
    await handleMention(project, payload('@knecht-test please fix'))
    const run = bootRun(project)
    expect(run).toMatchObject({ workflow: 'Checkout', workflowId: null, steps: [] })
    expect(readRunLog(run.id, 0).text).toContain(`Skipped the setup workflow '${workflow.name}'`)
  })

  it('a second mention while the boot run is pending adds only a mention run', async () => {
    const project = makeProject()
    await handleMention(project, payload('@knecht-test first'))
    await handleMention(project, payload('@knecht-test second'))

    const runs = db.select().from(schema.runs).where(eq(schema.runs.projectId, project.id)).all()
    expect(runs.filter(r => r.kind === 'workflow')).toHaveLength(1)
    expect(runs.filter(r => r.kind === 'mention')).toHaveLength(2)
    const followups = db.select().from(schema.followups).where(eq(schema.followups.sessionId, runs[0]!.sessionId)).all()
    expect(followups).toHaveLength(2)
  })

  it('a mention on an object with a live session gets its own run', async () => {
    const project = makeProject()
    const run = makeRun(project, [], { status: 'success' })
    db.update(schema.sessions).set({ envState: 'stopped' }).where(eq(schema.sessions.id, run.sessionId)).run()
    attachTestObject(run.sessionId, { integration: 'github', kind: 'issue', key: '5' })

    const outcome = await handleMention(project, payload('@knecht-test and now fix it'))
    expect(outcome).toContain(`on session ${run.sessionId}`)
    const mentionRun = db.select().from(schema.runs)
      .where(eq(schema.runs.sessionId, run.sessionId)).all()
      .find(r => r.kind === 'mention')!
    expect(mentionRun.workflow).toBe('Mention')
    const followup = db.select().from(schema.followups).where(eq(schema.followups.sessionId, run.sessionId)).get()!
    expect(followup.runId).toBe(mentionRun.id)
  })

  it('a comment on a pull request is a mention on that pull request', async () => {
    const project = makeProject()
    const outcome = await handleMention(project, payload('@knecht-test review this', {
      issue: { number: 7, title: 'Recolor the pill', html_url: 'https://x/pull/7', pull_request: { url: 'https://api/pulls/7' } },
    }))
    expect(outcome).toContain('queued setup run')
    const run = db.select().from(schema.runs).where(eq(schema.runs.projectId, project.id)).get()!
    expect(sessionObjectOf(run.sessionId)).toMatchObject({ objectIntegration: 'github', objectKind: 'pull_request', objectKey: '7' })
  })

  it('respects the project toggle', async () => {
    const project = makeProject({ mentionsEnabled: false })
    expect(await handleMention(project, payload('@knecht-test hello'))).toContain('mentions disabled')
  })
})
