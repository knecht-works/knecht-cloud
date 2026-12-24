import { beforeAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Project } from '#server/db/schema'
import { readRunLog } from '#server/stores/runs'
import { addMember, loginWithIdentity } from '#server/stores/members'
import { makeMember, makeProject, sessionObjectOf } from '../helpers/db'

vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))

const { db, schema } = await import('#server/db')
const { github } = await import('#server/integrations/github')
const { GIT_PROVIDERS } = await import('#server/git')
const { handleMention: handle } = await import('#server/utils/mentions')

function payload(body: string, overrides: Record<string, unknown> = {}) {
  return {
    action: 'created',
    issue: { number: 5, title: 'Broken build', html_url: 'https://x/issues/5' },
    comment: { id: 99, body, user: { id: 42, login: 'SamuelReichor', type: 'User' } },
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
  makeMember('samuelreichor', 42)
})

describe('handleMention', () => {
  it('ignores comments that do not mention the app, and non-members', async () => {
    const project = makeProject()
    expect(await handleMention(project, payload('just chatting'))).toContain('no mention')
    expect(await handleMention(project, payload('@knecht-test do it', {
      comment: { id: 1, body: '@knecht-test do it', user: { id: 7, login: 'stranger', type: 'User' } },
    }))).toContain('not an instance member')
    expect(await handleMention(project, payload('@knecht-test hi', {
      comment: { id: 1, body: '@knecht-test hi', user: { id: 8, login: 'other[bot]', type: 'Bot' } },
    }))).toContain('by Knecht itself')
  })

  const mentionBy = (id: number, login: string) =>
    payload('@knecht-test do it', { comment: { id: 1, body: '@knecht-test do it', user: { id, login, type: 'User' } } })

  it('knows a member by the GitHub account, not by a username someone else can take after a rename', async () => {
    const project = makeProject()
    expect(await handleMention(project, mentionBy(666, 'SamuelReichor'))).toContain('not an instance member')
    expect(await handleMention(project, mentionBy(42, 'samuel-renamed'))).toContain('queued setup run')
  })

  it('ignores an invited account until its first login', async () => {
    const project = makeProject()
    addMember({ login: 'invited', identity: { provider: 'github', username: 'invited' } })
    expect(await handleMention(project, mentionBy(50, 'invited'))).toContain('not an instance member')
    loginWithIdentity('github', { subject: '50', username: 'invited' }, {})
    expect(await handleMention(project, mentionBy(50, 'invited'))).toContain('queued setup run')
  })

  function bootRun(project: Project) {
    return db.select().from(schema.runs).where(eq(schema.runs.projectId, project.id)).all().find(r => r.kind === 'workflow')!
  }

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

  describe('with the boot commands in knecht.yaml', () => {
    const meta = {
      framework: null,
      frameworkVersion: null,
      favicon: null,
      ddevEnv: { webserver: null, phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null, detected: {
        source: 'generated' as const,
        fields: {},
        repoConfig: { bootCommands: 'composer install' },
        warnings: [],
      } },
    }
    const bootsPreview = { workflow: 'Boot preview', steps: [{ type: 'ddev-start', id: 'mention-preview' }] }

    it('boots the preview', async () => {
      const project = makeProject({ ddevEnv: meta.ddevEnv })
      await handleMention(project, payload('@knecht-test please fix'))
      expect(bootRun(project)).toMatchObject(bootsPreview)
    })

    it('boots the preview when the stack of the project is not known yet', async () => {
      const lookup = vi.spyOn(GIT_PROVIDERS.github, 'projectMeta').mockResolvedValueOnce(meta)
      const project = makeProject({ ddevEnv: null })
      await handleMention(project, payload('@knecht-test please fix'))
      expect(bootRun(project)).toMatchObject(bootsPreview)
      lookup.mockRestore()
    })

    it('still answers the mention when the stack cannot be looked up', async () => {
      const lookup = vi.spyOn(GIT_PROVIDERS.github, 'projectMeta').mockRejectedValueOnce(new Error('GitHub is down'))
      const project = makeProject({ ddevEnv: null })
      expect(await handleMention(project, payload('@knecht-test please fix'))).toContain('queued setup run')
      expect(bootRun(project)).toMatchObject({ workflow: 'Checkout', steps: [] })
      lookup.mockRestore()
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
