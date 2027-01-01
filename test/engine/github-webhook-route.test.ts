import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import type { Project } from '#server/db/schema'
import type { TriggerConfig } from '#shared/utils/trigger-form'
import { attachTestObject, getSessionRow, makeMember, makeProject, makeSession } from '../helpers/db'
import { describeIntegrationWebhook, makeTrigger, makeWorkflow, runsOf, type WebhookRequest } from '../helpers/integration-webhook-suite'
import { github as githubApp } from '../helpers/fakes/github'

vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
const onDefaultBranchPush = vi.fn()
vi.mock('#server/utils/security', () => ({ onDefaultBranchPush }))

const { saveGithubAppCredentials } = await import('#server/utils/github-credentials')
const { github } = await import('#server/integrations/github')
const { db, schema } = await import('#server/db')
const handler = (await import('#server/api/github/webhook.post')).default

const SECRET = 'whsec-test'

interface GithubDelivery {
  event: string
  payload: object
}

function request({ event, payload }: GithubDelivery, secret = SECRET): WebhookRequest {
  const body = JSON.stringify(payload)
  return {
    body,
    headers: {
      'x-github-event': event,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
  }
}

function deliver(event: string, payload: object) {
  return callRoute(handler, request({ event, payload }))
}

const PR_PUSHED: TriggerConfig = { kind: 'pull_request', event: { type: 'pushed' }, conditions: [] }
const PR_MERGED: TriggerConfig = { kind: 'pull_request', event: { type: 'merged' }, conditions: [] }

function makeGithubTrigger(projectIds: number[], config: TriggerConfig = PR_PUSHED) {
  return makeTrigger('github', projectIds, config)
}

const repo = (project: { repoId: string, fullName: string }) => ({ id: Number(project.repoId), full_name: project.fullName })

let repoN = 0
function makeRepoProject() {
  const name = `repo-${++repoN}`
  return makeProject({ name, fullName: `knecht-works/${name}` })
}

const ISSUE = { number: 12, title: 'Login broken', body: 'It fails on submit.', html_url: 'https://x/issues/12' }
const FILLED = { ...ISSUE, user: { login: 'ann' }, assignees: [{ login: 'bob' }], labels: [{ name: 'bug' }] }

function pullRequest(project: Project, action: string, extra: object = {}, fields: object = {}): GithubDelivery {
  const pr = { number: 7, title: 'Update Craft', html_url: 'https://x/pull/7', head: { ref: 'feat', repo: { full_name: project.fullName } }, base: { ref: 'main' }, ...fields }
  return { event: 'pull_request', payload: { action, pull_request: pr, repository: repo(project), ...extra } }
}

function commented(project: Project, body: string, user: { id: number, login: string, type: string }): GithubDelivery {
  return { event: 'issue_comment', payload: { action: 'created', issue: ISSUE, comment: { id: 1, body, user }, repository: repo(project) } }
}

describeIntegrationWebhook<Project, GithubDelivery>({
  integration: github,
  handler,
  configure: () => {
    saveGithubAppCredentials({ appId: '1', slug: 'knecht-test', clientId: 'c', clientSecret: 'x', privateKey: 'x', webhookSecret: SECRET })
    makeMember('samuelreichor', 42)
  },
  request,
  makeProject: makeRepoProject,
  unknownProject: () => ({ event: 'issues', payload: { action: 'opened', issue: ISSUE, repository: { id: 999_999, full_name: 'x/y' } } }),
  object: () => ({ integration: 'github', kind: 'issue', key: '12' }),
  created: {
    config: { kind: 'issue', event: { type: 'opened' }, conditions: [] },
    delivery: project => ({ event: 'issues', payload: { action: 'opened', issue: ISSUE, repository: repo(project) } }),
    run: () => ({
      trigger: 'github',
      branch: 'main',
      inputs: { event: 'issues', identifier: '12', title: 'Login broken', body: 'It fails on submit.', url: 'https://x/issues/12' },
    }),
    session: () => ({ objectIntegration: 'github', objectKind: 'issue', objectKey: '12', objectTitle: 'Login broken', objectUrl: 'https://x/issues/12' }),
  },
  labeled: {
    config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [] },
    notGained: project => [
      { event: 'issues', payload: { action: 'opened', issue: ISSUE, repository: repo(project) } },
      { event: 'issues', payload: { action: 'labeled', issue: ISSUE, label: { name: 'other' }, repository: repo(project) } },
    ],
    gained: project => ({ event: 'issues', payload: { action: 'labeled', issue: ISSUE, label: { name: 'knecht' }, repository: repo(project) } }),
  },
  filters: [
    {
      config: { kind: 'issue', event: { type: 'opened' }, conditions: [] },
      delivery: project => ({ event: 'issues', payload: { action: 'opened', issue: FILLED, repository: repo(project) } }),
      values: { author: 'ann', assignee: 'bob', label: 'bug' },
    },
    {
      config: { kind: 'pull_request', event: { type: 'opened' }, conditions: [] },
      delivery: project => ({ event: 'pull_request', payload: { action: 'opened', pull_request: { ...FILLED, draft: true, head: { ref: 'feat' }, base: { ref: 'develop' } }, repository: repo(project) } }),
      values: { author: 'ann', assignee: 'bob', label: 'bug', draft: 'draft', head: 'feat', base: 'develop' },
    },
  ],
  events: [
    {
      config: { kind: 'issue', event: { type: 'opened' }, conditions: [] },
      delivery: project => ({ event: 'issues', payload: { action: 'opened', issue: ISSUE, repository: repo(project) } }),
      run: { trigger: 'github', branch: 'main', inputs: { event: 'issues', identifier: '12' } },
    },
    {
      config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [] },
      delivery: project => ({ event: 'issues', payload: { action: 'labeled', issue: ISSUE, label: { name: 'knecht' }, repository: repo(project) } }),
      others: project => [{ event: 'issues', payload: { action: 'labeled', issue: ISSUE, label: { name: 'other' }, repository: repo(project) } }],
      run: { trigger: 'github', branch: 'main', inputs: { event: 'issues', identifier: '12' } },
    },
    {
      config: { kind: 'issue', event: { type: 'assigned', values: ['bob'] }, conditions: [] },
      delivery: project => ({ event: 'issues', payload: { action: 'assigned', issue: ISSUE, assignee: { login: 'bob' }, repository: repo(project) } }),
      others: project => [{ event: 'issues', payload: { action: 'assigned', issue: ISSUE, assignee: { login: 'alice' }, repository: repo(project) } }],
      run: { trigger: 'github', branch: 'main', inputs: { event: 'issues', identifier: '12' } },
    },
    {
      config: { kind: 'pull_request', event: { type: 'opened' }, conditions: [] },
      delivery: project => pullRequest(project, 'opened'),
      run: { trigger: 'github', branch: 'feat', inputs: { event: 'pull_request', identifier: '7' } },
    },
    {
      config: { kind: 'pull_request', event: { type: 'ready_for_review' }, conditions: [] },
      delivery: project => pullRequest(project, 'ready_for_review'),
      run: { trigger: 'github', branch: 'feat', inputs: { event: 'pull_request', identifier: '7' } },
    },
    {
      config: { kind: 'pull_request', event: { type: 'pushed' }, conditions: [] },
      delivery: project => pullRequest(project, 'synchronize'),
      run: { trigger: 'github', branch: 'feat', inputs: { event: 'pull_request', identifier: '7' } },
    },
    {
      config: { kind: 'pull_request', event: { type: 'labeled', values: ['knecht'] }, conditions: [] },
      delivery: project => pullRequest(project, 'labeled', { label: { name: 'knecht' } }),
      others: project => [pullRequest(project, 'labeled', { label: { name: 'other' } })],
      run: { trigger: 'github', branch: 'feat', inputs: { event: 'pull_request', identifier: '7' } },
    },
    {
      config: { kind: 'pull_request', event: { type: 'merged' }, conditions: [] },
      delivery: (project) => {
        makeSession(project, { branch: 'feat' })
        return pullRequest(project, 'closed', {}, { merged: true })
      },
      run: { trigger: 'github', branch: 'feat', inputs: { event: 'pull_request', identifier: '7' } },
    },
  ],
  closed: project => ({ event: 'issues', payload: { action: 'closed', issue: ISSUE, repository: repo(project) } }),
  reopened: project => ({ event: 'issues', payload: { action: 'reopened', issue: ISSUE, repository: repo(project) } }),
  comment: {
    mention: project => commented(project, '@knecht-works please', { id: 42, login: 'samuelreichor', type: 'User' }),
    fromSelf: project => commented(project, '@knecht-works I am Knecht', { id: 43, login: 'knecht-test[bot]', type: 'Bot' }),
    withoutMention: project => commented(project, 'just chatting', { id: 42, login: 'samuelreichor', type: 'User' }),
    replyCount: project => githubApp.comments.filter(c => c.repo === project.name && c.issue === 12).length,
  },
})

describe('github webhook route, vendor specifics', () => {
  it('fires no trigger on a push, but plans the security of a push to the default branch again', async () => {
    const project = makeProject()
    const trigger = makeGithubTrigger([project.id])
    const res = await deliver('push', { ref: `refs/heads/${project.defaultBranch}`, repository: repo(project) })
    expect(res.status).toBe(200)
    expect(runsOf(trigger.id)).toHaveLength(0)
    expect(onDefaultBranchPush).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: project.id }))

    onDefaultBranchPush.mockClear()
    await deliver('push', { ref: 'refs/heads/feature', repository: repo(project) })
    expect(onDefaultBranchPush).not.toHaveBeenCalled()
  })

  it('fires nothing for a stored config without a kind, and still answers the delivery', async () => {
    const project = makeRepoProject()
    const trigger = db.insert(schema.triggers).values({ source: 'git', workflowId: makeWorkflow().id, projectIds: [project.id], config: {} }).returning().get()
    const res = await deliver('issues', { action: 'opened', issue: ISSUE, repository: repo(project) })
    expect(res.json).toEqual({ ok: true, runIds: [] })
    expect(runsOf(trigger.id)).toHaveLength(0)
  })

  describe('a merged pull request', () => {
    const closed = (project: Project, merged: boolean, head = 'feat') => ({
      action: 'closed',
      pull_request: { number: 7, title: 'Update Craft', html_url: 'https://x/pull/7', state: 'closed', merged, updated_at: '2026-12-19T10:00:00Z', head: { ref: head, repo: { full_name: project.fullName } }, base: { ref: 'main' } },
      repository: repo(project),
    })
    const sessionCount = async (projectId: number) => (await import('#server/stores/sessions')).listSessionIds(projectId).length

    it('runs in the session that holds the pull request, which stays closed', async () => {
      const project = makeRepoProject()
      const session = makeSession(project, { branch: 'feat' })
      attachTestObject(session.id, { integration: 'github', kind: 'pull_request', key: '7' })
      const trigger = makeGithubTrigger([project.id], PR_MERGED)
      await deliver('pull_request', closed(project, true))
      expect(runsOf(trigger.id)).toMatchObject([{ sessionId: session.id, branch: 'feat' }])
      expect(getSessionRow(session.id).status).toBe('closed')
    })

    it('runs in the session that worked on the head branch when the pull request was opened elsewhere', async () => {
      const project = makeRepoProject()
      const session = makeSession(project, { branch: 'feat' })
      const trigger = makeGithubTrigger([project.id], PR_MERGED)
      await deliver('pull_request', closed(project, true))
      expect(runsOf(trigger.id)).toMatchObject([{ sessionId: session.id }])
    })

    it('starts nothing and opens no session without a session of its own', async () => {
      const project = makeRepoProject()
      const trigger = makeGithubTrigger([project.id], PR_MERGED)
      await deliver('pull_request', closed(project, true))
      expect(runsOf(trigger.id)).toHaveLength(0)
      expect(await sessionCount(project.id)).toBe(0)
    })

    it('starts nothing when the pull request was closed without a merge', async () => {
      const project = makeRepoProject()
      const session = makeSession(project, { branch: 'feat' })
      attachTestObject(session.id, { integration: 'github', kind: 'pull_request', key: '7' })
      const trigger = makeGithubTrigger([project.id], PR_MERGED)
      await deliver('pull_request', closed(project, false))
      expect(runsOf(trigger.id)).toHaveLength(0)
    })

    it('passes the base branch filter only for the branch it was merged into', async () => {
      const project = makeRepoProject()
      makeSession(project, { branch: 'feat' })
      const trigger = makeGithubTrigger([project.id], { ...PR_MERGED, conditions: [{ field: 'base', op: 'is', values: ['develop'] }] })
      await deliver('pull_request', closed(project, true))
      expect(runsOf(trigger.id)).toHaveLength(0)
    })
  })
})
