import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { fireTrigger } from '#server/utils/triggers'
import { resolveSession, setObjectlessSessionStatus, syncObjectStatus, withSessionFooter, withSessionLinks } from '#server/utils/sessions'
import { attachTestObject, getSessionRow, makeProject, makeRun, sessionObjectOf } from '../helpers/db'
import { sessionHasActiveWork } from '#server/stores/sessions'

let n = 0
function makePublishedWorkflow() {
  return db.insert(schema.workflows).values({
    name: `session-test-${++n}`,
    steps: [{ type: 'bash', command: 'true', id: 'run' }],
    publishedAt: new Date(),
  }).returning().get()
}

function makeTrigger(workflowId: number, projectIds: number[]) {
  return db.insert(schema.triggers).values({ source: 'git', workflowId, projectIds }).returning().get()
}

describe('resolveSession', () => {
  it('refreshes the object title on later events', () => {
    const project = makeProject()
    const object = { integration: 'github' as const, kind: 'issue' as const, key: '3', title: 'Old title' }
    const first = resolveSession(project, object, null)
    resolveSession(project, { ...object, title: 'New title' }, null)
    expect(sessionObjectOf(first.id).objectTitle).toBe('New title')
  })
})

describe('fireTrigger with objects', () => {
  it('routes two firings on the same object into ONE session', () => {
    const project = makeProject()
    const wf = makePublishedWorkflow()
    const trigger = makeTrigger(wf.id, [project.id])
    const object = { integration: 'github' as const, kind: 'issue' as const, key: '9', title: 'Flaky' }

    const [first] = fireTrigger(trigger, { object })
    const [second] = fireTrigger(trigger, { object })
    const runA = db.select().from(schema.runs).where(eq(schema.runs.id, first!)).get()!
    const runB = db.select().from(schema.runs).where(eq(schema.runs.id, second!)).get()!
    expect(runA.sessionId).toBe(runB.sessionId)

    expect(sessionObjectOf(runA.sessionId)).toMatchObject({ objectIntegration: 'github', objectKind: 'issue', objectKey: '9' })
  })

  it('gives objectless firings their own one-shot sessions', () => {
    const project = makeProject()
    const wf = makePublishedWorkflow()
    const trigger = makeTrigger(wf.id, [project.id])

    const [first] = fireTrigger(trigger, {})
    const [second] = fireTrigger(trigger, {})
    const runA = db.select().from(schema.runs).where(eq(schema.runs.id, first!)).get()!
    const runB = db.select().from(schema.runs).where(eq(schema.runs.id, second!)).get()!
    expect(runA.sessionId).not.toBe(runB.sessionId)
  })
})

describe('syncObjectStatus', () => {
  it('ignores objects Knecht never worked on', () => {
    const project = makeProject()
    expect(() => syncObjectStatus(project.id, { integration: 'github', kind: 'issue', key: '999' }, 'closed')).not.toThrow()
  })
})

describe('setObjectlessSessionStatus', () => {
  it('leaves a session with an object to its object', () => {
    const project = makeProject()
    const session = resolveSession(project, { integration: 'github', kind: 'issue', key: '31' }, null)
    expect(setObjectlessSessionStatus(session, 'closed')).toBe(false)
    expect(getSessionRow(session.id).status).toBe('open')
  })
})

describe('sessionHasActiveWork', () => {
  it('sees queued runs and queued follow-ups, not finished ones', () => {
    const project = makeProject()
    const run = makeRun(project, []) // status 'queued'
    expect(sessionHasActiveWork(run.sessionId)).toBe(true)

    db.update(schema.runs).set({ status: 'success' }).where(eq(schema.runs.id, run.id)).run()
    expect(sessionHasActiveWork(run.sessionId)).toBe(false)

    const followup = db.insert(schema.followups).values({
      sessionId: run.sessionId,
      runId: run.id,
      prompt: 'more',
    }).returning().get()
    expect(sessionHasActiveWork(run.sessionId)).toBe(true)

    db.update(schema.followups).set({ status: 'failed' }).where(eq(schema.followups.id, followup.id)).run()
    expect(sessionHasActiveWork(run.sessionId)).toBe(false)
  })
})

describe('withSessionLinks', () => {
  beforeEach(() => {
    process.env.KNECHT_BASE_URL = 'http://lvh.me:3333'
  })
  afterEach(() => {
    delete process.env.KNECHT_BASE_URL
  })

  const issue = { integration: 'github' as const, kind: 'issue' as const, key: '5' }

  it('turns a screenshot the agent embeds into a link that opens it in the session', () => {
    const project = makeProject()
    const run = makeRun(project, [])
    const text = withSessionLinks('Home:\n\n![Home page](.knecht/browser/page-1.png) ![](/var/www/html/.knecht/browser/b.png)', run.sessionId, issue)
    const url = `http://lvh.me:3333/projects/${project.id}/sessions?session=${run.sessionId}`
    expect(text).toBe(`Home:\n\n[Screenshot: Home page](${url}&image=page-1.png) [Screenshot](${url}&image=b.png)\n\n---\n**Session:** ${url}`)
  })

  it('never links a PR thread to itself', () => {
    const project = makeProject()
    const run = makeRun(project, [], { prUrl: 'https://x/pull/9' })
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, run.sessionId)).run()
    const pr = { integration: 'github' as const, kind: 'pull_request' as const, key: '9' }
    attachTestObject(run.sessionId, pr)

    expect(withSessionLinks('done', run.sessionId, pr)).toBe('done')
  })
})

describe('withSessionFooter', () => {
  beforeEach(() => {
    process.env.KNECHT_BASE_URL = 'http://lvh.me:3333'
  })
  afterEach(() => {
    delete process.env.KNECHT_BASE_URL
  })

  it('links a code session to the session in Knecht instead of a preview it does not have', () => {
    const project = makeProject()
    const run = makeRun(project, [])
    expect(withSessionFooter('', run.sessionId)).toBe(`**Session:** http://lvh.me:3333/projects/${project.id}/sessions?session=${run.sessionId}`)
  })
})
