import { describe, expect, it } from 'vitest'
import { onTopics } from '#server/utils/live'
import { deleteProjectCascade } from '#server/stores/projects'
import { updateSession } from '#server/stores/sessions'
import { cancelActiveRun, claimQueuedRun, createRun, finishRunningRun, retryEndedRun } from '#server/stores/runs'
import { cancelActiveFollowups, claimQueuedFollowup, createFollowup, deleteQueuedFollowup, finishRunningFollowup, retryFailedFollowup } from '#server/stores/followups'
import { transcriptSink } from '#server/utils/agent-items'
import { createRunStep, updateRunStep } from '#server/stores/run-steps'
import { insertObjectRow } from '#server/stores/session-objects'
import { syncObjectStatus } from '#server/utils/sessions'
import type { Run } from '#server/db/schema'
import { makeProject, makeRun, makeSession } from '../helpers/db'
import { consumeInvite, createInvite, revokeInvite } from '#server/stores/invites'

function nextBatch(): Promise<string[]> {
  return new Promise((resolve) => {
    const off = onTopics((topics) => {
      off()
      resolve(topics.sort())
    })
  })
}

describe('live topics', () => {
  it('announces a session change on the session', async () => {
    const { sessionId } = makeRun(makeProject(), [])
    const batch = nextBatch()
    updateSession(sessionId, { envState: 'up' })
    expect(await batch).toEqual(['runs', `session:${sessionId}`])
  })

  it('announces every transition of a run, a step or a turn on its session', async () => {
    const project = makeProject()
    const { id: sessionId } = makeSession(project)
    const announced = async (change: () => unknown, topics = ['runs', `session:${sessionId}`]) => {
      const batch = nextBatch()
      change()
      expect(await batch).toEqual(topics)
    }

    let run!: Run
    await announced(() => run = createRun({ projectId: project.id, sessionId, workflow: 'x', steps: [] }))
    await announced(() => claimQueuedRun(run.id))
    let step = 0
    await announced(() => step = createRunStep({ runId: run.id, stepIndex: 0, stepId: 'a', type: 'bash' }), [`session:${sessionId}`])
    await announced(() => updateRunStep(step, { status: 'failed' }), [`session:${sessionId}`])
    await announced(() => finishRunningRun(run.id, 'failed'))
    await announced(() => retryEndedRun(run.id))
    await announced(() => cancelActiveRun(run.id))

    let turn = 0
    const send = () => turn = createFollowup({ sessionId, runId: run.id, prompt: 'x' }).id
    await announced(send)
    await announced(() => claimQueuedFollowup(turn))
    await announced(() => finishRunningFollowup(turn, 'failed'))
    await announced(() => retryFailedFollowup(turn))
    await announced(() => cancelActiveFollowups({ sessionId }))
    await announced(send)
    await announced(() => deleteQueuedFollowup(turn))
  })

  it('announces a pull request that closes while its session stays open', async () => {
    const project = makeProject()
    const { id: sessionId } = makeSession(project)
    const pr = { integration: 'github', kind: 'pull_request', key: '7' } as const
    insertObjectRow(sessionId, project.id, { integration: 'github', kind: 'issue', key: '3' })
    insertObjectRow(sessionId, project.id, pr)
    await nextBatch()
    const batch = nextBatch()
    expect(syncObjectStatus(project.id, pr, 'closed')).toMatchObject({ status: 'open' })
    expect(await batch).toEqual(['runs', `session:${sessionId}`])
  })

  it('announces the sessions that go with a deleted project', async () => {
    const project = makeProject()
    const { id: sessionId } = makeSession(project)
    const batch = nextBatch()
    deleteProjectCascade(project.id, [sessionId])
    expect(await batch).toEqual(expect.arrayContaining(['runs', `session:${sessionId}`]))
  })

  it('announces nothing for what a turn writes into its transcript', async () => {
    const run = makeRun(makeProject(), [], { status: 'success' })
    const turn = createFollowup({ sessionId: run.sessionId, runId: run.id, prompt: 'x', status: 'running' })
    await nextBatch()
    const topics: string[] = []
    const off = onTopics(batch => topics.push(...batch))
    const sink = transcriptSink(run.sessionId, turn.id)
    for (const text of ['a', 'ab', 'abc']) sink.item({ key: 'reply', type: 'message', text })
    await new Promise(resolve => setTimeout(resolve, 200))
    off()
    expect(topics).toEqual([])
  })

  it('announces every invite change, so other tabs see new and used links', async () => {
    let batch = nextBatch()
    const { invite, token } = createInvite('owner')
    expect(await batch).toEqual(['invites'])
    batch = nextBatch()
    consumeInvite(token)
    expect(await batch).toEqual(['invites'])
    batch = nextBatch()
    revokeInvite(invite.id)
    expect(await batch).toEqual(['invites'])
  })
})
