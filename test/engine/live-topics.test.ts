import { describe, expect, it } from 'vitest'
import { onTopics } from '#server/utils/live'
import { updateSession } from '#server/stores/sessions'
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
