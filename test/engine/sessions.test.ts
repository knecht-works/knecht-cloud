import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { fireTrigger } from '#server/utils/triggers'
import { findObjectSession } from '#server/stores/sessions'
import { resolveSession, sessionHasActiveWork, setObjectlessSessionStatus, syncObjectStatus, withSessionFooter, withSessionLinks } from '#server/utils/sessions'
import { attachTestObject, getSessionRow, makeProject, makeRun, sessionObjectOf } from '../helpers/db'

let n = 0
function makePublishedWorkflow() {
  return db.insert(schema.workflows).values({
    name: `session-test-${++n}`,
    steps: [{ type: 'bash', command: 'true', id: 'run' }],
    publishedAt: new Date(),
  }).returning().get()
}

function makeTrigger(workflowId: number, projectIds: number[]) {
  return db.insert(schema.triggers).values({ source: 'github', workflowId, projectIds }).returning().get()
}

describe('resolveSession', () => {
  it('creates one session per object and finds it again', () => {
    const project = makeProject()
    const object = { integration: 'github' as const, kind: 'issue' as const, key: '17', url: 'https://x/17', title: 'Bug' }

    const first = resolveSession(project, object, null)
    expect(sessionObjectOf(first.id)).toMatchObject({ objectIntegration: 'github', objectKind: 'issue', objectKey: '17' })
    expect(first.branch).toBe('main')

    const again = resolveSession(project, object, 'feature-x')
    expect(again.id).toBe(first.id)
    expect(again.branch).toBe('main')
  })

  it('refreshes the object title on later events', () => {
    const project = makeProject()
    const object = { integration: 'github' as const, kind: 'issue' as const, key: '3', title: 'Old title' }
    const first = resolveSession(project, object, null)
    resolveSession(project, { ...object, title: 'New title' }, null)
    expect(sessionObjectOf(first.id).objectTitle).toBe('New title')
  })

  it('creates a fresh one-shot session for every objectless event', () => {
    const project = makeProject()
    const a = resolveSession(project, null, null)
    const b = resolveSession(project, null, null)
    expect(a.id).not.toBe(b.id)
    expect(sessionObjectOf(a.id).objectKind).toBeNull()
  })

  it('keeps the same object separate across projects', () => {
    const a = makeProject()
    const b = makeProject()
    const object = { integration: 'github' as const, kind: 'pull_request' as const, key: '5' }
    expect(resolveSession(a, object, null).id).not.toBe(resolveSession(b, object, null).id)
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
  it('mirrors close and reopen onto the session', () => {
    const project = makeProject()
    const object = { integration: 'github' as const, kind: 'issue' as const, key: '21' }
    const session = resolveSession(project, object, null)

    syncObjectStatus(project.id, object, 'closed')
    expect(getSessionRow(session.id).status).toBe('closed')
    expect(getSessionRow(session.id).closedAt).not.toBeNull()

    syncObjectStatus(project.id, object, 'open')
    expect(getSessionRow(session.id).status).toBe('open')
    expect(getSessionRow(session.id).closedAt).toBeNull()

    expect(findObjectSession(project.id, object)?.id).toBe(session.id)
  })

  it('ignores objects Knecht never worked on', () => {
    const project = makeProject()
    expect(() => syncObjectStatus(project.id, { integration: 'github', kind: 'issue', key: '999' }, 'closed')).not.toThrow()
  })
})

describe('setObjectlessSessionStatus', () => {
  it('closes and reopens a session without objects', () => {
    const session = resolveSession(makeProject(), null, null)
    expect(session.status).toBe('open')

    expect(setObjectlessSessionStatus(session, 'closed')).toBe(true)
    expect(getSessionRow(session.id)).toMatchObject({ status: 'closed' })
    expect(getSessionRow(session.id).closedAt).not.toBeNull()

    expect(setObjectlessSessionStatus(getSessionRow(session.id), 'open')).toBe(true)
    expect(getSessionRow(session.id)).toMatchObject({ status: 'open', closedAt: null })
  })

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

  it('links a code session to the session in Knecht', () => {
    const project = makeProject()
    const run = makeRun(project, [])
    expect(withSessionLinks('just triage', run.sessionId, issue))
      .toBe(`just triage\n\n---\n**Session:** http://lvh.me:3333/projects/${project.id}/sessions?session=${run.sessionId}`)
  })

  it('links no preview page of its own in a preview session, only the PR once opened', () => {
    const project = makeProject()
    const run = makeRun(project, [])
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, run.sessionId)).run()
    attachTestObject(run.sessionId, issue)

    expect(withSessionLinks('done', run.sessionId, issue)).toBe('done')

    db.update(schema.runs).set({ prUrl: 'https://x/pull/9' }).where(eq(schema.runs.id, run.id)).run()
    expect(withSessionLinks('done', run.sessionId, issue)).toBe('done\n\n---\n**PR:** https://x/pull/9')
  })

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

  it('leaves the body of a preview session alone', () => {
    const run = makeRun(makeProject(), [])
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, run.sessionId)).run()
    expect(withSessionFooter('Fixes #5', run.sessionId)).toBe('Fixes #5')
  })

  it('links a code session to the session in Knecht instead of a preview it does not have', () => {
    const project = makeProject()
    const run = makeRun(project, [])
    expect(withSessionFooter('', run.sessionId)).toBe(`**Session:** http://lvh.me:3333/projects/${project.id}/sessions?session=${run.sessionId}`)
  })
})
