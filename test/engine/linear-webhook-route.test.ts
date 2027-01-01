import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'
import { describeIntegrationWebhook, makeTrigger, replyToLastMention, runsOf, type WebhookRequest } from '../helpers/integration-webhook-suite'
import type { TriggerConfig } from '#shared/utils/trigger-form'
import type { SessionObject } from '#server/utils/sessions'
import { allOf } from '../helpers/trigger-conditions'

const KNECHT_ACCOUNT = 'knecht-account-id'

const LABELS = { 'l-knecht': 'knecht', 'l-bug': 'bug' } as const
const STATES = [
  { id: 's-todo', name: 'Todo', type: 'unstarted' },
  { id: 's-progress', name: 'In Progress', type: 'started' },
  { id: 's-review', name: 'In Review', type: 'started' },
  { id: 's-done', name: 'Done', type: 'completed' },
]
const USERS: Record<string, string> = { 'user-1': 'Ann Example', 'user-2': 'Bob', [KNECHT_ACCOUNT]: 'Knecht' }
const handle = vi.hoisted(() => (name: string) => name.toLowerCase().replace(/\s+/g, ''))

type Fetched = Record<string, unknown> & { id: string, identifier: string }
const api = vi.hoisted(() => ({
  issues: new Map<string, Record<string, unknown>>(),
  comment: {} as Record<string, unknown>,
  replies: [] as { issueId: string, body: string, parentId?: string | null }[],
  comments: [] as { id: string, user: { id: string, name: string, displayName: string } }[],
  assigned: [] as (string | null)[],
}))
vi.mock('#server/integrations/linear/api', async importOriginal => ({
  ...await importOriginal<typeof import('#server/integrations/linear/api')>(),
  getLinearIssue: async (id: string) => {
    const issue = api.issues.get(id)
    if (!issue) throw new Error('not found')
    return issue
  },
  listLinearStates: async () => STATES,
  getLinearComment: async () => api.comment,
  getLinearHandle: async (id: string) => handle(USERS[id] ?? id),
  listLinearComments: async () => api.comments,
  addLinearComment: async (issueId: string, body: string, parentId?: string | null) => {
    api.replies.push({ issueId, body, parentId })
    return {}
  },
  updateLinearIssue: async (id: string, input: { assigneeId?: string | null }) => {
    if (!('assigneeId' in input)) return
    api.assigned.push(input.assigneeId ?? null)
    api.issues.get(id)!.assignee = input.assigneeId ? { id: input.assigneeId, name: USERS[input.assigneeId] ?? input.assigneeId } : null
  },
}))
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))

const { linear } = await import('#server/integrations/linear')
const { linearConnection } = await import('#server/integrations/linear/credentials')
const { setProjectLink } = await import('#server/stores/project-links')
const handler = (await import('#server/api/linear/webhook.post')).default

const SECRET = 'lin_wh_secret'

function request(payload: object, secret = SECRET): WebhookRequest {
  const body = JSON.stringify(payload)
  return { body, headers: { 'linear-signature': createHmac('sha256', secret).update(body).digest('hex') } }
}

function deliver(payload: object) {
  return callRoute(handler, request(payload))
}

let keyN = 0
function makeLinearProject() {
  const project = makeProject()
  const teamKey = `T${++keyN}`
  setProjectLink(project.id, 'linear', teamKey)
  return { ...project, teamKey }
}

function makeLinearTrigger(projectId: number, config: TriggerConfig) {
  return makeTrigger('linear', [projectId], config)
}

type LinearProject = { teamKey: string }

interface Overrides {
  stateId?: string
  labelIds?: (keyof typeof LABELS)[]
  assigneeId?: string | null
  priority?: number
}

const issueUrl = (project: LinearProject) => `https://linear.app/acme/issue/${project.teamKey}-12/login-broken`

// Stages what the API answers for the issue and returns the `data` of its delivery.
function item(project: LinearProject, { stateId = 's-todo', labelIds = ['l-knecht', 'l-bug'], assigneeId = null, priority = 0 }: Overrides = {}) {
  const fetched: Fetched = {
    id: `li-${project.teamKey}`,
    identifier: `${project.teamKey}-12`,
    title: 'Login broken',
    description: 'It fails on **submit**.',
    url: issueUrl(project),
    priority,
    state: STATES.find(s => s.id === stateId),
    creator: { id: 'user-1', name: USERS['user-1'], displayName: handle(USERS['user-1']!) },
    assignee: assigneeId ? { id: assigneeId, name: USERS[assigneeId] } : null,
    labels: { nodes: labelIds.map(id => ({ id, name: LABELS[id] })) },
  }
  api.issues.set(fetched.id, fetched).set(fetched.identifier, fetched)
  return { id: fetched.id, identifier: fetched.identifier, title: fetched.title, url: fetched.url, stateId, labelIds, assigneeId, priority }
}

function created(project: LinearProject, overrides: Overrides = {}) {
  return { action: 'create', type: 'Issue', data: item(project, overrides) }
}

function updated(project: LinearProject, updatedFrom: Record<string, unknown>, overrides: Overrides = {}) {
  return { action: 'update', type: 'Issue', data: item(project, overrides), updatedFrom }
}

function commented(project: LinearProject, comment: { id: string, body: string, userId: string, mentions?: string[], parentId?: string }) {
  const data = item(project)
  api.comment = {
    id: comment.id,
    body: comment.body,
    bodyData: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: (comment.mentions ?? []).map(id => ({ type: 'suggestion_userMentions', attrs: { id } })) }] }),
    user: { id: comment.userId, name: USERS[comment.userId] ?? 'Bob' },
    parent: comment.parentId ? { id: comment.parentId } : null,
    issue: api.issues.get(data.id),
  }
  return { action: 'create', type: 'Comment', data: { id: comment.id, body: comment.body, issueId: data.id, userId: comment.userId } }
}

describeIntegrationWebhook<ReturnType<typeof makeLinearProject>, object>({
  integration: linear,
  handler,
  configure: () => linearConnection.save({ apiKey: 'k' }, { webhookSecret: SECRET, accountName: 'Knecht', accountId: KNECHT_ACCOUNT }),
  request,
  makeProject: makeLinearProject,
  unknownProject: () => created({ teamKey: 'NOPE' }),
  object: project => ({ integration: 'linear', kind: 'issue', key: `${project.teamKey}-12` }),
  created: {
    config: { kind: 'issue', event: { type: 'created' }, conditions: [] },
    delivery: project => created(project),
    run: project => ({
      trigger: 'linear',
      branch: 'main',
      inputs: {
        event: 'created',
        identifier: `${project.teamKey}-12`,
        title: 'Login broken',
        body: 'It fails on **submit**.',
        url: issueUrl(project),
        status: 'Todo',
        assignee: '',
        labels: ['knecht', 'bug'],
        author: 'Ann Example',
      },
    }),
    session: project => ({
      objectIntegration: 'linear',
      objectKind: 'issue',
      objectKey: `${project.teamKey}-12`,
      objectTitle: 'Login broken',
      objectUrl: issueUrl(project),
    }),
  },
  labeled: {
    config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [] },
    notGained: project => [
      updated(project, { labelIds: ['l-knecht'] }, { labelIds: ['l-knecht', 'l-bug'] }),
      updated(project, { labelIds: [] }, { labelIds: ['l-bug'] }),
      updated(project, { title: 'old' }, { labelIds: ['l-knecht'] }),
    ],
    gained: project => updated(project, { labelIds: ['l-bug'] }, { labelIds: ['l-bug', 'l-knecht'] }),
  },
  filters: [{
    config: { kind: 'issue', event: { type: 'created' }, conditions: [] },
    delivery: project => created(project, { assigneeId: KNECHT_ACCOUNT, priority: 2 }),
    values: { assignee: 'self', label: 'bug', priority: 'high' },
  }],
  events: [
    {
      config: { kind: 'issue', event: { type: 'created' }, conditions: [] },
      delivery: project => created(project, { labelIds: ['l-bug'] }),
      run: { trigger: 'linear', inputs: { event: 'created' } },
    },
    {
      config: { kind: 'issue', event: { type: 'assigned' }, conditions: [] },
      delivery: project => updated(project, { assigneeId: null }, { assigneeId: KNECHT_ACCOUNT }),
      run: { trigger: 'linear', inputs: { event: 'assigned', assignee: 'Knecht' } },
    },
    {
      config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [] },
      delivery: project => updated(project, { labelIds: ['l-bug'] }, { labelIds: ['l-bug', 'l-knecht'] }),
      run: { trigger: 'linear', inputs: { event: 'labeled' } },
    },
    {
      config: { kind: 'issue', event: { type: 'entered' }, conditions: [], scope: { values: ['In Review'] } },
      delivery: project => updated(project, { stateId: 's-todo' }, { stateId: 's-review' }),
      others: project => [updated(project, { stateId: 's-todo' }, { stateId: 's-progress' })],
      run: { trigger: 'linear', inputs: { event: 'entered', status: 'In Review' } },
    },
  ],
  closed: project => updated(project, { stateId: 's-todo' }, { stateId: 's-done' }),
  reopened: project => updated(project, { stateId: 's-done' }, { stateId: 's-todo' }),
  comment: {
    mention: project => commented(project, { id: 'c-77', body: '@bot please fix the login', userId: 'user-1', mentions: [KNECHT_ACCOUNT] }),
    fromSelf: project => commented(project, { id: 'c-79', body: '@knecht I am Knecht', userId: KNECHT_ACCOUNT }),
    withoutMention: project => commented(project, { id: 'c-80', body: 'just chatting', userId: 'user-1', mentions: ['user-1'] }),
    replyCount: project => api.replies.filter(r => r.issueId === `li-${project.teamKey}`).length,
  },
  recorded: {
    status: linearConnection.status,
    createdSummary: project => `Issue.create ${project.teamKey}-12`,
  },
})

describe('linear webhook route, vendor specifics', () => {
  it('fires on a move into the configured status type, but not on a move within it', async () => {
    const project = makeLinearProject()
    const trigger = makeLinearTrigger(project.id, { kind: 'issue', event: { type: 'entered' }, conditions: [], scope: { values: ['type:started'] } })
    await deliver(updated(project, { stateId: 's-done' }, { stateId: 's-todo' }))
    expect(runsOf(trigger.id)).toHaveLength(0)
    await deliver(updated(project, { stateId: 's-todo' }, { stateId: 's-progress' }))
    expect(runsOf(trigger.id)).toHaveLength(1)
    await deliver(updated(project, { stateId: 's-progress' }, { stateId: 's-review' }))
    expect(runsOf(trigger.id)).toHaveLength(1)
  })

  it('fires an assignment with a scope only while the issue is in that status', async () => {
    const project = makeLinearProject()
    const trigger = makeLinearTrigger(project.id, { kind: 'issue', event: { type: 'assigned' }, conditions: [], scope: { values: ['type:unstarted'] } })
    await deliver(updated(project, { assigneeId: null }, { assigneeId: KNECHT_ACCOUNT, stateId: 's-progress' }))
    expect(runsOf(trigger.id)).toHaveLength(0)
    await deliver(updated(project, { assigneeId: null }, { assigneeId: KNECHT_ACCOUNT }))
    expect(runsOf(trigger.id)).toHaveLength(1)
  })

  it('holds back issues its label and priority filters exclude', async () => {
    const project = makeLinearProject()
    const trigger = makeLinearTrigger(project.id, { kind: 'issue', event: { type: 'created' }, conditions: allOf({ label: ['knecht'], priority: ['urgent', 'high'] }) })
    await deliver(created(project, { labelIds: ['l-bug'], priority: 2 }))
    await deliver(created(project, { priority: 4 }))
    await deliver(created(project))
    expect(runsOf(trigger.id)).toHaveLength(0)
    await deliver(created(project, { priority: 2 }))
    expect(runsOf(trigger.id)).toHaveLength(1)
  })

  it('holds the issue while it works and hands it back to whoever gave it to Knecht, else the creator', async () => {
    const project = makeLinearProject()
    const object: SessionObject = { integration: 'linear', kind: 'issue', key: `${project.teamKey}-12` }
    const { take, handBack } = linear.capabilities.assignee!

    item(project, { assigneeId: 'user-2' })
    expect(await take(project, object)).toEqual({ id: 'user-2', name: 'Bob' })
    expect(await take(project, object)).toBeNull()
    expect(await handBack(project, object, { id: 'user-3', name: 'Sam' })).toEqual({ summary: `handed ${object.key} back to Sam`, holder: { id: 'user-3', name: 'Sam' } })
    expect(api.assigned).toEqual([KNECHT_ACCOUNT, 'user-3'])

    api.assigned.length = 0
    item(project)
    expect(await take(project, object)).toBeNull()
    expect((await handBack(project, object, null)).summary).toBe(`handed ${object.key} back to Ann Example`)
    expect(api.assigned).toEqual([KNECHT_ACCOUNT, 'user-1'])

    // Somebody took it from Knecht meanwhile: it stays theirs.
    api.assigned.length = 0
    item(project, { assigneeId: 'user-2' })
    expect(await handBack(project, object, null)).toEqual({ summary: `left ${object.key} with Bob`, holder: { id: 'user-2', name: 'Bob' } })
    expect(api.assigned).toEqual([])
  })

  it('replies under the top comment of the thread the mention is in, addressed to its author by handle', async () => {
    const project = makeLinearProject()
    await deliver(commented(project, { id: 'c-90', body: '@knecht have a look', userId: 'user-2' }))
    await replyToLastMention(linear, project, 'On it')
    expect(api.replies.at(-1)).toMatchObject({ parentId: 'c-90', body: expect.stringMatching(/^@bob On it/) })

    await deliver(commented(project, { id: 'c-91', body: '@knecht and now?', userId: 'user-1', parentId: 'c-90' }))
    await replyToLastMention(linear, project, 'On it')
    expect(api.replies.at(-1)).toMatchObject({ parentId: 'c-90', body: expect.stringMatching(/^@annexample /) })
  })

  it('turns the full names the agent writes into the handles Linear mentions by', async () => {
    const project = makeLinearProject()
    item(project)
    api.comments = [{ id: 'c-1', user: { id: 'user-2', name: 'Bob', displayName: 'bob' } }]
    const object: SessionObject = { integration: 'linear', kind: 'issue', key: `${project.teamKey}-12` } as const
    await linear.capabilities.comment(project, object, 'Thanks @Ann Example, and @Bob: done.', null)
    expect(api.replies.at(-1)!.body).toBe('Thanks @annexample, and @bob: done.')
    api.comments = []
  })

  it('skips comments that are not on an issue and events Knecht does not use', async () => {
    const project = makeLinearProject()
    const payload = commented(project, { id: 'c-81', body: '@knecht hello', userId: 'user-1' })
    api.comment = { ...api.comment, issue: null }
    expect((await deliver(payload)).json).toEqual({ ok: true, skipped: 'no matching project' })
    expect((await deliver({ action: 'create', type: 'Project', data: { id: 'p-1' } })).json).toEqual({ ok: true, skipped: 'no matching project' })
  })
})
