import { describe, expect, it } from 'vitest'
import { runLogTimeline } from '~/utils/run-log'

const step = { stepId: 'boot', parentStepId: null, type: 'ddev-start', origin: 'workflow', status: 'running', params: null, finishedAt: null } as const

describe('runLogTimeline', () => {
  it('ends a step still winding down with its cancelled run', () => {
    const [row] = runLogTimeline([step], { status: 'cancelled', finishedAt: 1000 })
    expect(row).toMatchObject({ status: 'cancelled', finishedAt: 1000 })
  })

  it('leaves a step of a running run open', () => {
    const [row] = runLogTimeline([step], { status: 'running', finishedAt: null })
    expect(row).toMatchObject({ status: 'running', finishedAt: null })
  })
})
