import { describe, expect, it } from 'vitest'
import { currentRun } from '#shared/utils/run'

describe('the run a session is about', () => {
  it('is the running one a runner executes, a session start included, over a mention that runs beside it', () => {
    const mention = { id: 2, status: 'running' as const, kind: 'mention' }
    const start = { id: 1, status: 'running' as const, kind: 'workflow' }
    expect(currentRun([mention, start])).toBe(start)
    expect(currentRun([mention, { ...start, status: 'success' as const }])).toBe(mention)
  })

  it.each(['workflow', 'session-start', 'task'])('is a running %s over a mention that runs beside it', (kind) => {
    const mention = { id: 2, status: 'running' as const, kind: 'mention' }
    const run = { id: 1, status: 'running' as const, kind }
    expect(currentRun([mention, run])).toBe(run)
  })
})
