import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'
import { allOf } from '../helpers/trigger-conditions'
import { segmentsText, type TriggerSegment } from '#shared/utils/trigger-form'

vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))

const { db, schema } = await import('#server/db')
const { deleteProjectLinks, setProjectLink } = await import('#server/stores/project-links')
const create = (await import('#server/api/triggers/index.post')).default
const list = (await import('#server/api/triggers/index.get')).default
const patch = (await import('#server/api/triggers/[id].patch')).default
const fireRoute = (await import('#server/api/triggers/[id]/fire.post')).default

let n = 0
function makeWorkflow() {
  return db.insert(schema.workflows).values({
    name: `triggers-api-${++n}`,
    steps: [{ type: 'bash', command: 'true', id: 'run' }],
    publishedAt: new Date(),
  }).returning().get()
}

function post(body: object) {
  return callRoute(create, { body })
}

function update(id: number, body: object) {
  return callRoute(patch, { method: 'PATCH', route: '/triggers/:id', path: `/triggers/${id}`, body })
}

function fire(id: number) {
  return callRoute(fireRoute, { route: '/triggers/:id/fire', path: `/triggers/${id}/fire` })
}

function row(id: number) {
  return db.select().from(schema.triggers).where(eq(schema.triggers.id, id)).get()!
}

interface Described {
  id: number
  event: string
  kind: string
  on: TriggerSegment[]
  conditions: TriggerSegment[][]
  scope?: TriggerSegment[]
  config: unknown
}

// The config goes into the row as it is, past the checks of the routes: this is about reading it back.
async function described(source: { source: 'git' | 'security' | 'tracker' | 'schedule' | 'manual', integration?: 'jira' | 'linear' | 'plane' }, config: Record<string, unknown>) {
  const { id } = db.insert(schema.triggers).values({ ...source, workflowId: makeWorkflow().id, projectIds: [], config }).returning().get()
  const res = await callRoute(list, { method: 'GET' })
  const summary = (res.json as Described[]).find(t => t.id === id)!
  expect(summary.config).toEqual(config)
  return {
    event: summary.event,
    kind: summary.kind,
    on: segmentsText(summary.on),
    conditions: summary.conditions.map(segmentsText),
    ...(summary.scope ? { scope: segmentsText(summary.scope) } : {}),
  }
}

describe('GET /api/triggers', () => {
  it('describes the stored config of a git trigger', async () => {
    const git = { source: 'git' } as const
    expect(await described(git, {
      kind: 'pull_request',
      event: { type: 'labeled', values: ['knecht', 'bug'] },
      conditions: [{ field: 'base', op: 'is', values: ['main', 'releases/*'] }, { field: 'draft', op: 'is-not', values: ['draft'] }],
    })).toEqual({ event: 'On pull request · label knecht, bug', kind: 'Pull request', on: 'label knecht, bug', conditions: ['base branch is main, releases/*', 'pr state is not Draft'] })
    expect(await described(git, { kind: 'pull_request', event: { type: 'merged' }, conditions: [] }))
      .toEqual({ event: 'On pull request · merged', kind: 'Pull request', on: 'merged', conditions: [] })
    expect(await described(git, { kind: 'issue', event: { type: 'assigned', values: ['octocat'] }, conditions: [{ field: 'label', op: 'is', values: ['bug'] }] }))
      .toEqual({ event: 'On issue · assigned to octocat', kind: 'Issue', on: 'assigned to octocat', conditions: ['label is bug'] })
  })

  it('names an event its form no longer offers, and says nothing of a config without a known kind', async () => {
    const git = { source: 'git' } as const
    expect(await described(git, { kind: 'issue', event: { type: 'renamed' }, conditions: [] }))
      .toEqual({ event: 'On issue · renamed', kind: 'Issue', on: 'renamed', conditions: [] })
    expect(await described(git, { kind: 'discussion', event: { type: 'opened' }, conditions: [] })).toEqual({ event: 'On ', kind: '', on: '', conditions: [] })
    expect(await described(git, {})).toEqual({ event: 'On ', kind: '', on: '', conditions: [] })
  })

  it('describes the stored config of a security trigger', async () => {
    expect(await described({ source: 'security' }, {
      kind: 'advisory',
      event: { type: 'published' },
      conditions: [
        { field: 'severity', op: 'is', values: ['project-minimum', 'critical'] },
        { field: 'fix', op: 'is-not', values: ['update'] },
        { field: 'package', op: 'is', values: ['craftcms/*'] },
      ],
    })).toEqual({
      event: 'On new advisory',
      kind: '',
      on: 'new advisory',
      conditions: ['severity is \u2265 Project minimum, critical', 'fix is not Update in the manifest', 'package is craftcms/*'],
    })
  })

  it('describes the stored config of a tracker trigger in the words of its tracker', async () => {
    const trackers = [
      { integration: 'jira', group: 'category:done', noun: 'ticket', status: 'status', anyDone: 'any Done status' },
      { integration: 'linear', group: 'type:completed', noun: 'issue', status: 'status', anyDone: 'any Completed status' },
      { integration: 'plane', group: 'group:completed', noun: 'work item', status: 'state', anyDone: 'any Completed state' },
    ] as const
    for (const { integration, group, noun, status, anyDone } of trackers) {
      const tracker = { source: 'tracker', integration } as const
      expect(await described(tracker, { kind: 'issue', event: { type: 'created' }, conditions: [] }), integration)
        .toEqual({ event: `On ${noun} created`, kind: '', on: `${noun} created`, conditions: [] })
      expect(await described(tracker, { kind: 'issue', event: { type: 'assigned' }, conditions: [{ field: 'assignee', op: 'is-not', values: ['self'] }], scope: { values: ['Todo', group] } }), integration)
        .toEqual({ event: `On assigned to Knecht · in ${status} Todo, ${anyDone}`, kind: '', on: 'assigned to Knecht', conditions: ['assignee is not Knecht'], scope: `${status} Todo, ${anyDone}` })
      expect(await described(tracker, { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: [{ field: 'label', op: 'is', values: ['bug'] }] }), integration)
        .toEqual({ event: 'On label knecht', kind: '', on: 'label knecht', conditions: ['label is bug'] })
      expect(await described(tracker, { kind: 'issue', event: { type: 'entered' }, conditions: [], scope: { values: ['In Review', group] } }), integration)
        .toEqual({ event: `On ${status} In Review, ${anyDone}`, kind: '', on: `${status} In Review, ${anyDone}`, conditions: [] })
    }
  })

  it('describes a manual and a schedule trigger without an event in their config', async () => {
    expect(await described({ source: 'manual' }, {})).toEqual({ event: 'Run on demand', kind: '', on: 'Run on demand', conditions: [] })
    expect(await described({ source: 'schedule' }, { timezone: 'Europe/Vienna' })).toEqual({ event: 'Paused', kind: '', on: 'Paused', conditions: [] })
  })
})

describe('POST /api/triggers', () => {
  it('rejects an invalid cron expression', async () => {
    const res = await post({ source: 'schedule', workflowId: makeWorkflow().id, projectIds: [], cron: 'every day' })
    expect(res.status).toBe(400)
    expect(res.json).toMatchObject({ statusMessage: 'Invalid cron expression' })
  })

  it('stores a schedule timezone, computes nextFireAt in it, and rejects invalid timezones', async () => {
    const wf = makeWorkflow()
    const bad = await post({ source: 'schedule', workflowId: wf.id, projectIds: [], cron: '0 1 * * *', config: { timezone: 'Mars/Olympus' } })
    expect(bad.status).toBe(400)

    const vienna = await post({ source: 'schedule', workflowId: wf.id, projectIds: [], cron: '0 1 * * *', config: { timezone: 'Europe/Vienna' } })
    const ny = await post({ source: 'schedule', workflowId: wf.id, projectIds: [], cron: '0 1 * * *', config: { timezone: 'America/New_York' } })
    expect(vienna.status).toBe(200)
    expect(ny.status).toBe(200)
    expect(vienna.json).toMatchObject({ config: { timezone: 'Europe/Vienna' } })
    const viennaNext = row((vienna.json as { id: number }).id).nextFireAt!
    const nyNext = row((ny.json as { id: number }).id).nextFireAt!
    expect(viennaNext.getTime()).not.toBe(nyNext.getTime())
  })

  it('refuses events and conditions the kind does not declare', async () => {
    const wf = makeWorkflow()
    const config = (extra: object) => ({ source: 'git', workflowId: wf.id, projectIds: [], config: { kind: 'issue', event: { type: 'opened' }, ...extra } })
    expect((await post(config({ event: undefined }))).status).toBe(400)
    expect((await post(config({ event: undefined, on: [{ type: 'opened' }] }))).status).toBe(400)
    expect((await post(config({ event: { type: 'pushed' } }))).json).toMatchObject({ statusMessage: 'Unknown event "pushed"' })
    expect((await post(config({ conditions: allOf({ label: [] }) }))).json).toMatchObject({ statusMessage: 'Fill in or remove the "Label" condition.' })
  })

  it('takes the tracker of a tracker trigger, and only there', async () => {
    const wf = makeWorkflow()
    const project = makeProject()
    setProjectLink(project.id, 'jira', 'ROLE')
    const config = { kind: 'issue', event: { type: 'created' } }
    expect((await post({ source: 'tracker', workflowId: wf.id, projectIds: [project.id], config })).json).toMatchObject({ statusMessage: 'Pick the issue tracker' })
    expect((await post({ source: 'git', integration: 'jira', workflowId: wf.id, projectIds: [project.id], config })).status).toBe(400)
    expect((await post({ source: 'tracker', integration: 'github', workflowId: wf.id, projectIds: [project.id], config })).status).toBe(400)
    const res = await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [project.id], config })
    expect(res.json).toMatchObject({ source: 'tracker', integration: 'jira', via: 'jira' })
  })

  it('refuses the removed integration sources', async () => {
    for (const source of ['github', 'jira']) {
      expect((await post({ source, workflowId: makeWorkflow().id, projectIds: [], config: { kind: 'issue', event: { type: 'opened' } } })).status).toBe(400)
    }
  })

  it('creates a security trigger for at least one project and describes its conditions', async () => {
    const project = makeProject()
    const config = { kind: 'advisory', event: { type: 'published' }, conditions: allOf({ severity: ['critical', 'high'] }) }
    expect((await post({ source: 'security', workflowId: makeWorkflow().id, projectIds: [], config })).status).toBe(400)
    expect((await post({ source: 'security', workflowId: makeWorkflow().id, projectIds: [project.id], config: { ...config, conditions: allOf({ severity: ['urgent'] }) } })).status).toBe(400)
    const res = await post({ source: 'security', workflowId: makeWorkflow().id, projectIds: [project.id], config })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ source: 'security', via: null, event: 'On new advisory' })
  })

  it('creates a jira trigger only for projects linked to a Jira project', async () => {
    const wf = makeWorkflow()
    const linked = makeProject()
    setProjectLink(linked.id, 'jira', 'API')
    const other = makeProject()
    setProjectLink(other.id, 'jira', 'WEB')
    const unlinked = makeProject()
    expect((await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [], config: { kind: 'issue', event: { type: 'created' } } })).json)
      .toMatchObject({ statusMessage: 'A Jira trigger needs at least one project' })
    expect((await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id, unlinked.id], config: { kind: 'issue', event: { type: 'created' } } })).json)
      .toMatchObject({ statusMessage: expect.stringContaining('Link knecht-works/test-php to a Jira project first') })
    expect((await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id], config: { kind: 'issue', event: { type: 'entered' } } })).json)
      .toMatchObject({ statusMessage: '"Status reached" needs a status.' })
    expect((await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id], config: { kind: 'issue', event: { type: 'entered', values: ['To Do'] }, scope: { values: ['To Do'] } } })).json)
      .toMatchObject({ statusMessage: '"Status reached" takes no value' })
    const both = await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id, other.id], config: { kind: 'issue', event: { type: 'entered' }, scope: { values: ['category:done'] } } })
    expect(both.status).toBe(200)
    expect(both.json).toMatchObject({ projectIds: [linked.id, other.id], event: 'On any Done status' })
    expect(both.json).not.toHaveProperty('scope')
    const exact = await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id], config: { kind: 'issue', event: { type: 'entered' }, scope: { values: ['In Progress', 'category:done'] } } })
    expect(exact.json).toMatchObject({ event: 'On status In Progress, any Done status' })
    const scoped = await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id], config: { kind: 'issue', event: { type: 'assigned' }, scope: { values: ['To Do', 'category:new'] } } })
    expect(scoped.status).toBe(200)
    expect(scoped.json).toMatchObject({ event: 'On assigned to Knecht · in status To Do, any To Do status' })
    expect(segmentsText((scoped.json as { scope: TriggerSegment[] }).scope)).toBe('status To Do, any To Do status')
    expect((await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id], config: { kind: 'issue', event: { type: 'labeled' } } })).json)
      .toMatchObject({ statusMessage: '"Label added" needs a value.' })
    const res = await post({ source: 'tracker', integration: 'jira', workflowId: wf.id, projectIds: [linked.id], config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: allOf({ issueType: ['Bug'] }) } })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ source: 'tracker', integration: 'jira', event: 'On label knecht', config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] }, conditions: allOf({ issueType: ['Bug'] }) } })
  })

  it('refuses a branch on a pull request trigger', async () => {
    const res = await post({ source: 'git', workflowId: makeWorkflow().id, projectIds: [], config: { kind: 'pull_request', event: { type: 'opened' } }, branch: 'develop' })
    expect(res.status).toBe(400)
    expect(res.json).toMatchObject({ statusMessage: 'A pull request trigger works on the pull request branch' })
  })

  it('refuses an unknown workflow', async () => {
    const res = await post({ source: 'schedule', workflowId: 999_999, projectIds: [], cron: '0 9 * * *' })
    expect(res.status).toBe(404)
  })
})

describe('PATCH /api/triggers/:id', () => {
  it('toggles active and recomputes the schedule', async () => {
    const created = await post({ source: 'schedule', workflowId: makeWorkflow().id, projectIds: [], cron: '0 9 * * *' })
    const id = (created.json as { id: number }).id
    const paused = await update(id, { active: false })
    expect(paused.json).toMatchObject({ active: false, event: 'Paused', on: [{ kind: 'text', text: 'Paused' }] })
    expect(row(id).nextFireAt).toBeNull()
    const resumed = await update(id, { active: true })
    expect(resumed.json).toMatchObject({ active: true })
    expect(row(id).nextFireAt).not.toBeNull()
  })

  it('pauses a trigger that is no longer valid, and resumes it only once it is', async () => {
    const project = makeProject()
    setProjectLink(project.id, 'jira', 'PAUSE')
    const { json } = await post({ source: 'tracker', integration: 'jira', workflowId: makeWorkflow().id, projectIds: [project.id], config: { kind: 'issue', event: { type: 'created' } } })
    const { id } = json as { id: number }
    deleteProjectLinks(project.id)

    expect((await update(id, { active: false, projectIds: [project.id] })).status).toBe(400)
    const paused = await update(id, { active: false })
    expect(paused.status).toBe(200)
    expect(paused.json).toMatchObject({ id, active: false })
    expect(row(id).active).toBe(false)

    expect((await update(id, { active: true })).status).toBe(400)
    expect(row(id).active).toBe(false)
    setProjectLink(project.id, 'jira', 'PAUSE')
    expect((await update(id, { active: true })).status).toBe(200)
  })

  it('switching a git trigger to a schedule clears its config', async () => {
    const created = await post({ source: 'git', workflowId: makeWorkflow().id, projectIds: [], config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] } } })
    const id = (created.json as { id: number }).id
    const res = await update(id, { source: 'schedule', cron: '*/15 * * * *' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ source: 'schedule', endpoint: '*/15 * * * *', config: {} })
  })
  it('keeps the config when only projects change', async () => {
    const created = await post({ source: 'git', workflowId: makeWorkflow().id, projectIds: [], config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] } } })
    const id = (created.json as { id: number }).id
    const res = await update(id, { projectIds: [makeProject().id] })
    expect(res.json).toMatchObject({ event: 'On issue · label knecht' })
  })

  it('keeps the branch unless it is changed, and clears it with null', async () => {
    const created = await post({ source: 'git', workflowId: makeWorkflow().id, projectIds: [], config: { kind: 'issue', event: { type: 'opened' } }, branch: 'develop' })
    const id = (created.json as { id: number }).id
    expect((await update(id, { active: false })).json).toMatchObject({ branch: 'develop' })
    expect((await update(id, { config: { kind: 'pull_request', event: { type: 'opened' } } })).status).toBe(400)
    expect((await update(id, { branch: null })).json).toMatchObject({ branch: null })
  })
})

describe('POST /api/triggers/:id/fire', () => {
  it('refuses a trigger of another source', async () => {
    const { id } = (await post({ source: 'schedule', workflowId: makeWorkflow().id, projectIds: [makeProject().id], cron: '0 9 * * *' })).json as { id: number }
    expect((await fire(id)).status).toBe(400)
  })

  it('refuses a paused trigger and an unpublished workflow', async () => {
    const project = makeProject()
    const paused = (await post({ source: 'manual', workflowId: makeWorkflow().id, projectIds: [project.id] })).json as { id: number }
    await update(paused.id, { active: false })
    expect((await fire(paused.id)).status).toBe(409)

    const draft = db.insert(schema.workflows).values({ name: `triggers-api-${++n}`, steps: [] }).returning().get()
    const unpublished = (await post({ source: 'manual', workflowId: draft.id, projectIds: [project.id] })).json as { id: number }
    expect((await fire(unpublished.id)).status).toBe(409)
  })
})
