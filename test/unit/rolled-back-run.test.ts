import { describe, expect, it } from 'vitest'
import type { Step } from '#shared/utils/workflow'
import { runRolledBack } from '#shared/utils/run'

const bootOnly = [{ type: 'ddev-start', id: 'boot-preview' }] as Step[]
const workflow = [{ type: 'bash', id: 'work', command: 'true' }, { type: 'ddev-start', id: 'boot' }] as Step[]

describe('a cancelled run that only booted the preview', () => {
  it('counts as rolled back, a cancelled workflow with other steps does not', () => {
    expect(runRolledBack({ status: 'cancelled', workflowId: null, steps: bootOnly })).toBe(true)
    expect(runRolledBack({ status: 'cancelled', workflowId: null, steps: workflow })).toBe(false)
    expect(runRolledBack({ status: 'failed', workflowId: null, steps: bootOnly })).toBe(false)
  })

  it('does not count a workflow that only boots, or a workflow run cancelled before its steps were pinned', () => {
    expect(runRolledBack({ status: 'cancelled', workflowId: 1, steps: bootOnly })).toBe(false)
    expect(runRolledBack({ status: 'cancelled', workflowId: 1, steps: null })).toBe(false)
  })
})
