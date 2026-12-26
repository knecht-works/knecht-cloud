import { describe, expect, it } from 'vitest'
import { draftStepsSchema, publishStepsSchema, workflowIssues, workflowPatchSchema } from '#server/workflows/schema'
import { MAX_STEP_TIMEOUT_SECONDS, type Step } from '#shared/utils/workflow'
import { STEP_DEFS } from '~/utils/workflow-steps'

const issuesOf = (steps: object[]) => workflowIssues({ steps: steps as Step[], draftSteps: null })

describe('draftStepsSchema (loose editor drafts)', () => {
  it('rejects an unknown step type', () => {
    expect(draftStepsSchema.safeParse([{ type: 'teleport' }]).success).toBe(false)
  })

  it('enforces the depth cap through composite children', () => {
    const nest = (inner: object): object => ({ type: 'if', conditions: [], then: [inner] })
    const tooDeep = [nest(nest(nest({ type: 'bash' })))]
    const result = draftStepsSchema.safeParse(tooDeep)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain('nest deeper')
  })
})

describe('publishStepsSchema (the strict publish gate)', () => {
  it('rejects an empty workflow', () => {
    const result = publishStepsSchema.safeParse([])
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain('at least one step')
  })

  it('rejects a step missing its required params', () => {
    expect(publishStepsSchema.safeParse([{ type: 'bash' }]).success).toBe(false)
  })

  it('refuses a condition without a left side and an if without conditions', () => {
    const gate = (conditions: object[][]) => [{ type: 'if', conditions, then: [], else: [] }]
    expect(issuesOf(gate([[{ left: ' ', op: 'eq', right: '' }]]))).toEqual([{ path: [0, 'conditions', 0, 0, 'left'], message: 'Fill in the left side of the condition' }])
    expect(issuesOf(gate([]))).toEqual([{ path: [0, 'conditions'], message: 'Add at least one condition' }])
    expect(issuesOf(gate([[{ left: 'a', op: 'eq' }], []]))).toEqual([{ path: [0, 'conditions', 1], message: 'Add at least one condition' }])
    expect(issuesOf(gate([[{ left: '{{ inputs.status }}', op: 'eq', right: '' }]]))).toEqual([])
  })

  it('names a step inside a branch by its path', () => {
    expect(issuesOf([
      { type: 'bash', command: 'true' },
      { type: 'if', conditions: [[{ left: 'a', op: 'eq' }]], then: [], else: [{ type: 'loop', items: '3', steps: [{ type: 'bash', command: '\n' }] }] },
    ])).toEqual([{ path: [1, 'else', 0, 'steps', 0, 'command'], message: 'Command is required' }])
  })

  it('says what is wrong with a method, a timeout and an output format', () => {
    expect(issuesOf([{ type: 'http', method: 'OPTIONS', url: 'https://a.test' }])).toEqual([{ path: [0, 'method'], message: expect.stringContaining('GET, POST') }])
    expect(issuesOf([{ type: 'bash', command: 'true', timeoutSeconds: MAX_STEP_TIMEOUT_SECONDS + 1 }])).toEqual([{ path: [0, 'timeoutSeconds'], message: expect.stringContaining(String(MAX_STEP_TIMEOUT_SECONDS)) }])
    expect(issuesOf([{ type: 'ai', prompt: 'x', output: 'summary' }])).toEqual([{ path: [0, 'output'], message: expect.stringContaining('\'summary\'') }])
  })

  it('takes an emptied output format as none', () => {
    expect(issuesOf([{ type: 'ai', prompt: 'x', output: '\n' }])).toEqual([])
  })

  it('refuses a blank value exactly in the fields the editor marks as required', () => {
    for (const def of STEP_DEFS) {
      const refused = def.fields.filter(({ key }) => {
        const step = { ...def.make(), [key]: ' ' } as Step
        return issuesOf([step]).some(i => i.path[1] === key)
      })
      expect(refused.map(f => f.key), def.type).toEqual(def.fields.filter(f => f.required).map(f => f.key))
    }
  })

  it('accepts a complete draft and backfills step ids', () => {
    const result = publishStepsSchema.parse([{ type: 'bash', command: 'echo hi' }])
    expect(result[0]).toMatchObject({ type: 'bash', command: 'echo hi' })
    expect(result[0]!.id).toBeTruthy()
  })
})

describe('workflowPatchSchema (partial autosave bodies)', () => {
  it('accepts each field on its own', () => {
    expect(workflowPatchSchema.safeParse({ enabled: false }).success).toBe(true)
    expect(workflowPatchSchema.safeParse({ description: '' }).success).toBe(true)
    expect(workflowPatchSchema.safeParse({ draftSteps: [{ type: 'bash' }] }).success).toBe(true)
  })

  it('rejects an invalid name', () => {
    expect(workflowPatchSchema.safeParse({ name: 'a/b' }).success).toBe(false)
    expect(workflowPatchSchema.safeParse({ name: '' }).success).toBe(false)
  })
})
