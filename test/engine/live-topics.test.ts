import { describe, expect, it } from 'vitest'
import { onTopics } from '#server/utils/live'
import { updateSession } from '#server/stores/sessions'
import { cancelActiveRun, claimQueuedRun, createRun, finishRunningRun, retryEndedRun } from '#server/stores/runs'
import { cancelActiveFollowups, claimQueuedFollowup, createFollowup, deleteQueuedFollowup, finishRunningFollowup, retryFailedFollowup } from '#server/stores/followups'
import { transcriptSink } from '#server/utils/agent-items'
import { makeProject, makeRun } from '../helpers/db'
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
  it('announces a session change on the runs of that session', async () => {
    const run = makeRun(makeProject(), [])
    const batch = nextBatch()
    updateSession(run.sessionId, { envState: 'up' })
    expect(await batch).toEqual(['run:' + run.id, 'runs'])
  })

  // What a page may offer for one run depends on the other runs and turns of its session.
  it('announces every transition of a run or a turn on all runs of its session', async () => {
    const project = makeProject()
    const shown = makeRun(project, [], { status: 'success' })
    const { sessionId } = shown
    const announced = async (change: () => unknown) => {
      const batch = nextBatch()
      change()
      expect(await batch).toEqual(expect.arrayContaining(['runs', `run:${shown.id}`]))
    }

    let run = shown
    await announced(() => run = createRun({ projectId: project.id, sessionId, workflow: 'x', steps: [] }))
    await announced(() => claimQueuedRun(run.id))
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
