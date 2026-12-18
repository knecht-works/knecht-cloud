import { describe, expect, it } from 'vitest'
import { db, schema } from '#server/db'
import { fireTrigger } from '#server/utils/triggers'
import { attachPullRequest, resolveObjectSession, resolveSession, syncObjectStatus } from '#server/utils/sessions'
import { getSessionRow, makeProject } from '../helpers/db'

const ticket = { integration: 'jira' as const, kind: 'issue' as const, key: 'KN-1', title: 'Login fails' }
const pr = (key: string) => ({ integration: 'github' as const, kind: 'pull_request' as const, key, title: 'Fix login' })

let n = 0
function makeTrigger(projectId: number) {
  const wf = db.insert(schema.workflows).values({
    name: `objects-test-${++n}`,
    steps: [{ type: 'bash', command: 'true', id: 'run' }],
    publishedAt: new Date(),
  }).returning().get()
  return db.insert(schema.triggers).values({ source: 'github', workflowId: wf.id, projectIds: [projectId] }).returning().get()
}

describe('a session holds the objects of one piece of work', () => {
  it('never matches a session still on its base branch', () => {
    const project = makeProject()
    const { session } = resolveObjectSession(project, null, null, 'develop')

    expect(resolveSession(project, pr('11'), 'develop').id).not.toBe(session.id)
  })

  it('never matches the default branch', () => {
    const project = makeProject()
    const session = resolveSession(project, null, null)

    expect(resolveSession(project, pr('8'), 'main').id).not.toBe(session.id)
  })
})

describe('work answers where it came from', () => {
  it('runs a workflow once per object version, per object', () => {
    const project = makeProject()
    const session = resolveSession(project, ticket, null)
    attachPullRequest(session, project, { number: 42, url: 'https://x/pull/42' }, 'Fix login')
    const trigger = makeTrigger(project.id)
    const version = '2026-11-18T14:03:12Z'

    expect(fireTrigger(trigger, { object: ticket, version })).toHaveLength(1)
    expect(fireTrigger(trigger, { object: pr('42'), version })).toHaveLength(1)
    expect(fireTrigger(trigger, { object: pr('42'), version })).toHaveLength(0)
  })
})

describe('session lifecycle', () => {
  it('reopens when a new open object attaches', () => {
    const project = makeProject()
    const session = resolveSession(project, ticket, null)
    syncObjectStatus(project.id, ticket, 'closed')

    attachPullRequest(getSessionRow(session.id), project, { number: 43, url: 'https://x/pull/43' }, 'Follow-up fix')
    expect(getSessionRow(session.id)).toMatchObject({ status: 'open', closedAt: null })
  })
})
