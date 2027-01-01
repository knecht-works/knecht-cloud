import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'
import { describeIntegrationWebhook, makeTrigger, replyToLastMention, runsOf, type WebhookRequest } from '../helpers/integration-webhook-suite'
import { allOf } from '../helpers/trigger-conditions'
import type { TriggerEventConfig } from '#shared/utils/trigger-form'

const api = vi.hoisted(() => ({
  comments: [] as { key: string, body: unknown, parentId?: string | null }[],
  statusCategories: {} as Record<string, string>,
  fetched: {
    id: '77',
    body: null as unknown,
    author: { accountId: 'user-1', displayName: 'Ann Example' },
    parentId: null as string | null,
  },
}))
vi.mock('#server/integrations/jira/api', async importOriginal => ({
  ...await importOriginal<typeof import('#server/integrations/jira/api')>(),
  getJiraComment: async () => api.fetched,
  getJiraIssueFields: async () => ({ reporter: { accountId: 'user-1', displayName: 'Ann Example' } }),
  getJiraStatusCategory: async (id: string) => api.statusCategories[id] ?? null,
  addJiraComment: async (key: string, body: unknown, parentId?: string | null) => {
    api.comments.push({ key, body, parentId })
    return { url: `https://acme.atlassian.net/browse/${key}` }
  },
}))
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))

const { jira } = await import('#server/integrations/jira')
const { jiraConnection, jiraCredentials } = await import('#server/integrations/jira/credentials')
const { setProjectLink } = await import('#server/stores/project-links')
const handler = (await import('#server/api/jira/webhook.post')).default

const KNECHT_ACCOUNT = 'knecht-account-id'

function request(payload: object, secret = jiraCredentials()?.webhookSecret ?? ''): WebhookRequest {
  const body = JSON.stringify(payload)
  return { body, headers: { 'x-hub-signature': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } }
}

function deliver(payload: object) {
  return callRoute(handler, request(payload))
}

let keyN = 0
function makeJiraProject() {
  const project = makeProject()
  const jiraProjectKey = `P${++keyN}`
  setProjectLink(project.id, 'jira', jiraProjectKey)
  return { ...project, jiraProjectKey }
}
type JiraProject = ReturnType<typeof makeJiraProject>

function makeJiraTrigger(projectId: number, event: TriggerEventConfig, fields: Record<string, string[]> = {}, scope?: string[]) {
  return makeTrigger('jira', [projectId], { kind: 'issue', event, conditions: allOf(fields), ...(scope ? { scope: { values: scope } } : {}) })
}

const ENTERED = { type: 'entered' }

const doc = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

function issue(project: { jiraProjectKey: string | null }, overrides: Record<string, unknown> = {}) {
  return {
    key: `${project.jiraProjectKey}-12`,
    fields: {
      summary: 'Login broken',
      description: doc('It fails on submit.'),
      status: { name: 'To Do', statusCategory: { key: 'new' } },
      assignee: null,
      reporter: { accountId: 'user-1', displayName: 'Ann Example' },
      labels: ['knecht', 'bug'],
      issuetype: { name: 'Bug' },
      project: { key: project.jiraProjectKey },
      ...overrides,
    },
  }
}

function updated(project: { jiraProjectKey: string | null }, items: object[], fields: Record<string, unknown> = {}) {
  return { webhookEvent: 'jira:issue_updated', issue: issue(project, fields), changelog: { items } }
}

function commented(project: JiraProject, fetched: Omit<typeof api.fetched, 'parentId'> & { parentId?: string }) {
  api.fetched = { parentId: null, ...fetched }
  return { webhookEvent: 'comment_created', issue: issue(project), comment: { id: Number(fetched.id) } }
}

describeIntegrationWebhook<JiraProject, object>({
  integration: jira,
  handler,
  configure: () => jiraConnection.save({ siteUrl: 'https://acme.atlassian.net', email: 'knecht@acme.test', apiToken: 't' }, { accountName: 'Knecht', accountId: KNECHT_ACCOUNT }),
  request,
  makeProject: makeJiraProject,
  unknownProject: () => ({ webhookEvent: 'jira:issue_created', issue: issue({ jiraProjectKey: 'NOPE' }) }),
  object: project => ({ integration: 'jira', kind: 'issue', key: `${project.jiraProjectKey}-12` }),
  created: {
    config: { kind: 'issue', event: { type: 'created' }, conditions: [] },
    delivery: project => ({ webhookEvent: 'jira:issue_created', issue: issue(project) }),
    run: project => ({
      trigger: 'jira',
      branch: 'main',
      inputs: {
        event: 'created',
        identifier: `${project.jiraProjectKey}-12`,
        title: 'Login broken',
        body: 'It fails on submit.',
        url: `https://acme.atlassian.net/browse/${project.jiraProjectKey}-12`,
        status: 'To Do',
        assignee: '',
        labels: ['knecht', 'bug'],
        author: 'Ann Example',
      },
    }),
    session: project => ({
      objectIntegration: 'jira',
      objectKind: 'issue',
      objectKey: `${project.jiraProjectKey}-12`,
      objectTitle: 'Login broken',
      objectUrl: `https://acme.atlassian.net/browse/${project.jiraProjectKey}-12`,
    }),
  },
  labeled: {
    config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [] },
    notGained: project => [
      updated(project, [{ field: 'labels', fromString: 'knecht', toString: 'knecht bug' }]),
      updated(project, [{ field: 'labels', fromString: '', toString: 'other' }]),
    ],
    gained: project => updated(project, [{ field: 'labels', fromString: 'bug', toString: 'bug knecht' }]),
  },
  filters: [{
    config: { kind: 'issue', event: { type: 'created' }, conditions: [] },
    delivery: project => ({ webhookEvent: 'jira:issue_created', issue: issue(project, { assignee: { accountId: KNECHT_ACCOUNT } }) }),
    values: { assignee: 'self', label: 'bug', issueType: 'Bug' },
  }],
  events: [
    {
      config: { kind: 'issue', event: { type: 'created' }, conditions: [] },
      delivery: project => ({ webhookEvent: 'jira:issue_created', issue: issue(project, { labels: ['bug'] }) }),
      run: { trigger: 'jira', inputs: { event: 'created' } },
    },
    {
      config: { kind: 'issue', event: { type: 'assigned' }, conditions: [] },
      delivery: project => updated(project, [{ field: 'assignee', from: null, to: KNECHT_ACCOUNT }], { assignee: { accountId: KNECHT_ACCOUNT, displayName: 'Knecht' } }),
      run: { trigger: 'jira', inputs: { event: 'assigned', assignee: 'Knecht' } },
    },
    {
      config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [] },
      delivery: project => updated(project, [{ field: 'labels', fromString: 'bug', toString: 'bug knecht' }]),
      run: { trigger: 'jira', inputs: { event: 'labeled' } },
    },
    {
      config: { kind: 'issue', event: { type: 'entered' }, conditions: [], scope: { values: ['In Review'] } },
      delivery: project => updated(project, [{ field: 'status', from: '1', to: '2', fromString: 'To Do', toString: 'In Review' }], { status: { name: 'In Review', statusCategory: { key: 'indeterminate' } } }),
      others: project => [updated(project, [{ field: 'status', from: '1', to: '3', fromString: 'To Do', toString: 'In Progress' }], { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } })],
      run: { trigger: 'jira', inputs: { event: 'entered', status: 'In Review' } },
    },
  ],
  closed: project => updated(project, [{ field: 'status', fromString: 'To Do', toString: 'Done' }], { status: { name: 'Done', statusCategory: { key: 'done' } } }),
  reopened: project => updated(project, [{ field: 'status', fromString: 'Done', toString: 'To Do' }]),
  comment: {
    mention: project => commented(project, {
      id: '77',
      body: {
        type: 'doc',
        version: 1,
        content: [{ type: 'paragraph', content: [
          { type: 'mention', attrs: { id: KNECHT_ACCOUNT, text: '@Knecht' } },
          { type: 'text', text: ' please fix the login' },
        ] }],
      },
      author: { accountId: 'user-1', displayName: 'Ann Example' },
    }),
    fromSelf: project => commented(project, { id: '79', body: doc('@knecht I am Knecht'), author: { accountId: KNECHT_ACCOUNT, displayName: 'Knecht' } }),
    withoutMention: project => commented(project, { id: '80', body: doc('just chatting'), author: { accountId: 'user-1', displayName: 'Ann Example' } }),
    replyCount: project => api.comments.filter(c => c.key === `${project.jiraProjectKey}-12`).length,
  },
  recorded: {
    status: jiraConnection.status,
    createdSummary: project => `jira:issue_created ${project.jiraProjectKey}-12`,
  },
})

describe('jira webhook route, vendor specifics', () => {
  it('fires on a transition into the configured status category, whatever the status is called', async () => {
    const project = makeJiraProject()
    const trigger = makeJiraTrigger(project.id, ENTERED, {}, ['category:done'])
    api.statusCategories = { 1: 'new', 2: 'indeterminate', 3: 'done', 4: 'done' }

    await deliver(updated(project, [{ field: 'status', from: '1', to: '2', fromString: 'To Do', toString: 'In Progress' }], { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }))
    expect(runsOf(trigger.id)).toHaveLength(0)
    await deliver(updated(project, [{ field: 'status', from: '2', to: '4', fromString: 'In Progress', toString: 'Released' }], { status: { name: 'Released', statusCategory: { key: 'done' } } }))
    expect(runsOf(trigger.id)).toHaveLength(1)
    await deliver(updated(project, [{ field: 'status', from: '4', to: '3', fromString: 'Released', toString: 'Done' }], { status: { name: 'Done', statusCategory: { key: 'done' } } }))
    expect(runsOf(trigger.id)).toHaveLength(1)

    await deliver({ webhookEvent: 'jira:issue_created', issue: issue(project, { status: { name: 'Closed', statusCategory: { key: 'done' } } }) })
    expect(runsOf(trigger.id)).toHaveLength(1)
  })

  it('fires an assignment with a scope only while the ticket is in that status', async () => {
    const project = makeJiraProject()
    const trigger = makeJiraTrigger(project.id, { type: 'assigned' }, {}, ['category:new'])
    const toKnecht = { assignee: { accountId: KNECHT_ACCOUNT, displayName: 'Knecht' } }
    await deliver(updated(project, [{ field: 'assignee', from: null, to: KNECHT_ACCOUNT }], { ...toKnecht, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }))
    expect(runsOf(trigger.id)).toHaveLength(0)
    await deliver(updated(project, [{ field: 'assignee', from: null, to: KNECHT_ACCOUNT }], toKnecht))
    expect(runsOf(trigger.id)).toHaveLength(1)
  })
  it('reports the ticket as changed unless Knecht changed it itself', async () => {
    const project = makeJiraProject()
    const parse = (user: string) => jira.webhook.parse(JSON.stringify({ ...updated(project, [{ field: 'assignee', from: null, to: 'someone-else' }]), user: { accountId: user } }), () => undefined)
    expect((await parse('user-2'))?.object).toMatchObject({ key: `${project.jiraProjectKey}-12` })
    expect((await parse(KNECHT_ACCOUNT))?.object).toBeUndefined()
  })

  it('replies under the top comment of the thread the mention is in, addressed to its author', async () => {
    const project = makeJiraProject()
    const bob = { accountId: 'user-2', displayName: 'Bob' }
    await deliver(commented(project, { id: '81', body: doc('@knecht have a look'), author: bob }))
    await replyToLastMention(jira, project, 'On it')
    expect(api.comments.at(-1)).toMatchObject({ parentId: '81' })

    await deliver(commented(project, { id: '83', body: doc('@knecht and now?'), author: bob, parentId: '81' }))
    await replyToLastMention(jira, project, 'On it')
    const reply = api.comments.at(-1) as { parentId: string, body: { content: { content: unknown[] }[] } }
    expect(reply.parentId).toBe('81')
    expect(reply.body.content[0]!.content[0]).toEqual({ type: 'mention', attrs: { id: 'user-2', text: '@Bob' } })
  })
})

describe('jira webhook route, tracker roles', () => {
  it('fires only the tracker triggers of Jira on a project linked to Jira and Linear', async () => {
    const project = makeJiraProject()
    setProjectLink(project.id, 'linear', `L${keyN}`)
    const config = { kind: 'issue', event: { type: 'created' }, conditions: [] }
    const viaJira = makeTrigger('jira', [project.id], config)
    const viaLinear = makeTrigger('linear', [project.id], config)

    await deliver({ webhookEvent: 'jira:issue_created', issue: issue(project) })

    expect(runsOf(viaJira.id)).toMatchObject([{ trigger: 'jira' }])
    expect(runsOf(viaLinear.id)).toEqual([])
  })
})
