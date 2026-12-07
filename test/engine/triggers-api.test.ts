import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'
import { allOf } from '../helpers/trigger-conditions'
import { segmentsText, type TriggerSegment } from '#shared/utils/trigger-form'

vi.mock('#server/daemon/dispatcher', () => ({ dispatchRuns: () => {} }))

const { db, schema } = await import('#server/db')
const { setProjectLink } = await import('#server/stores/project-links')
const create = (await import('#server/api/triggers/index.post')).default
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

describe('POST /api/triggers', () => {
  it('creates a schedule trigger with its next firing time', async () => {
    const project = makeProject()
    const wf = makeWorkflow()
    const res = await post({ source: 'schedule', workflowId: wf.id, projectIds: [project.id], cron: '0 9 * * *' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ source: 'schedule', endpoint: '0 9 * * *', workflowName: wf.name, projects: ['test-php'], active: true })
    expect((res.json as { event: string }).event).toMatch(/^Next run /)
    expect(row((res.json as { id: number }).id).nextFireAt).not.toBeNull()
  })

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

  it('creates a git trigger and describes it', async () => {
    const project = makeProject()
    const res = await post({ source: 'git', workflowId: makeWorkflow().id, projectIds: [project.id], config: { kind: 'pull_request', event: { type: 'opened' } } })
    expect(res.status).toBe(200)
    expect(res.json).toMatchSnapshot({
      id: expect.any(Number),
      workflowId: expect.any(Number),
      workflowName: expect.any(String),
      projectIds: [expect.any(Number)],
    })
  })

  it('describes git triggers by kind, event and conditions', async () => {
    const wf = makeWorkflow()
    const pr = await post({ source: 'git', workflowId: wf.id, projectIds: [], config: { kind: 'pull_request', event: { type: 'pushed' }, conditions: allOf({ base: ['main', 'staging'], draft: ['ready'] }) } })
    expect(pr.json).toMatchObject({ event: 'On pull request · pushed', kind: 'Pull request' })
    const { on, conditions } = pr.json as { on: TriggerSegment[], conditions: TriggerSegment[][] }
    expect(segmentsText(on)).toBe('pushed')
    expect(conditions.map(segmentsText)).toEqual(['base branch is main, staging', 'pr state is Ready for review'])
    expect(conditions[0]).toEqual([{ kind: 'text', text: 'base branch ' }, { kind: 'op', text: 'is' }, { kind: 'text', text: ' ' }, { kind: 'value', text: 'main, staging' }])
    const issues = await post({ source: 'git', workflowId: wf.id, projectIds: [], config: { kind: 'issue', event: { type: 'labeled', values: ['knecht', 'bug'] } } })
    expect(issues.json).toMatchObject({ event: 'On issue · label knecht, bug', conditions: [] })
    expect(issues.json).not.toHaveProperty('scope')
  })

  it('requires a label to trigger on labeled issues', async () => {
    const res = await post({ source: 'git', workflowId: makeWorkflow().id, projectIds: [], config: { kind: 'issue', event: { type: 'labeled' } } })
    expect(res.status).toBe(400)
    expect(res.json).toMatchObject({ statusMessage: '"Label added" needs a value.' })
  })

  it('refuses events and conditions the kind does not declare', async () => {
    const wf = makeWorkflow()
    const config = (extra: object) => ({ source: 'git', workflowId: wf.id, projectIds: [], config: { kind: 'issue', event: { type: 'opened' }, ...extra } })
    expect((await post(config({ event: undefined }))).status).toBe(400)
    expect((await post(config({ event: undefined, on: [{ type: 'opened' }] }))).status).toBe(400)
    expect((await post(config({ event: { type: 'pushed' } }))).json).toMatchObject({ statusMessage: 'Unknown event "pushed"' })
    expect((await post(config({ scope: { values: ['main'] } }))).json).toMatchObject({ statusMessage: 'This trigger takes no scope' })
    expect((await post(config({ conditions: allOf({ base: ['main'] }) }))).json).toMatchObject({ statusMessage: 'Unknown condition "base"' })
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

  it('creates a manual trigger for several projects', async () => {
    const projects = [makeProject(), makeProject()]
    const res = await post({ source: 'manual', workflowId: makeWorkflow().id, projectIds: projects.map(p => p.id) })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ source: 'manual', via: null, event: 'Run on demand', projectIds: projects.map(p => p.id) })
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

  it('stores the branch new sessions start from', async () => {
    const res = await post({ source: 'schedule', workflowId: makeWorkflow().id, projectIds: [], cron: '0 9 * * *', branch: 'develop' })
    expect(res.json).toMatchObject({ branch: 'develop' })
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

  it('switching a git trigger to a schedule clears its config', async () => {
    const created = await post({ source: 'git', workflowId: makeWorkflow().id, projectIds: [], config: { kind: 'issue', event: { type: 'labeled', values: ['knecht'] } } })
    const id = (created.json as { id: number }).id
    const res = await update(id, { source: 'schedule', cron: '*/15 * * * *' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ source: 'schedule', endpoint: '*/15 * * * *', config: {} })
  })

  it('switching a schedule to git clears the cron and validates the label', async () => {
    const created = await post({ source: 'schedule', workflowId: makeWorkflow().id, projectIds: [], cron: '0 9 * * *' })
    const id = (created.json as { id: number }).id
    const bad = await update(id, { source: 'git', config: { kind: 'issue', event: { type: 'labeled' } } })
    expect(bad.status).toBe(400)
    const res = await update(id, { source: 'git', config: { kind: 'issue', event: { type: 'labeled', values: ['go'] } } })
    expect(res.json).toMatchObject({ source: 'git', endpoint: null, event: 'On issue · label go' })
    expect(row(id)).toMatchObject({ cron: null, nextFireAt: null })
  })

  it('updates workflow and projects', async () => {
    const created = await post({ source: 'schedule', workflowId: makeWorkflow().id, projectIds: [], cron: '0 9 * * *' })
    const id = (created.json as { id: number }).id
    const wf = makeWorkflow()
    const project = makeProject({ name: 'other' })
    const res = await update(id, { workflowId: wf.id, projectIds: [project.id] })
    expect(res.json).toMatchObject({ workflowId: wf.id, workflowName: wf.name, projects: ['other'] })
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

  it('answers 404 for an unknown trigger', async () => {
    const res = await update(999_999, { active: false })
    expect(res.status).toBe(404)
  })
})

describe('POST /api/triggers/:id/fire', () => {
  it('starts one run in every project of a manual trigger', async () => {
    const projects = [makeProject(), makeProject()]
    const wf = makeWorkflow()
    const { id } = (await post({ source: 'manual', workflowId: wf.id, projectIds: projects.map(p => p.id) })).json as { id: number }

    const res = await fire(id)
    expect(res.status).toBe(200)
    const runs = db.select().from(schema.runs).where(eq(schema.runs.triggerId, id)).all()
    expect((res.json as { runIds: number[] }).runIds).toEqual(runs.map(r => r.id))
    expect(runs.map(r => r.projectId)).toEqual(projects.map(p => p.id))
    expect(runs.every(r => r.trigger === 'manual' && r.workflowId === wf.id)).toBe(true)
    expect(row(id).firedCount).toBe(1)
  })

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
