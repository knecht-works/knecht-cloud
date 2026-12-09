import { describe, expect, it } from 'vitest'
import { sessionFinishedARun } from '#server/stores/runs'
import { makeProject, makeRun } from '../helpers/db'

describe('sessionFinishedARun', () => {
  it('ignores cancelled runs, however many', () => {
    const project = makeProject()
    const first = makeRun(project, [], { status: 'cancelled' })
    makeRun(project, [], { sessionId: first.sessionId, status: 'cancelled' })
    expect(sessionFinishedARun(first.sessionId)).toBe(false)
    makeRun(project, [], { sessionId: first.sessionId, status: 'failed' })
    expect(sessionFinishedARun(first.sessionId)).toBe(true)
  })
})
