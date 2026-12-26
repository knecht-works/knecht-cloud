import { describe, expect, it } from 'vitest'
import type { WorkflowStep } from '~/utils/dashboard'
import { makeStep, openIssues, stepPristine } from '~/utils/workflow-steps'

const bash = (id: string, command = '') => ({ type: 'bash', id, command }) as WorkflowStep
const gate = (then: WorkflowStep[], left = '') => ({ type: 'if', id: 'gate', conditions: [[{ left, op: 'eq', right: '' }]], then, else: [] }) as WorkflowStep
const REQUIRED = 'Command is required'

describe('openIssues (what the editor shows of the last server check)', () => {
  it('finds the step and field of an issue inside a branch', () => {
    const steps = [bash('a', 'true'), gate([bash('b')])]
    const checked = { steps: structuredClone(steps), issues: [{ path: [1, 'then', 0, 'command'], message: REQUIRED }, { path: [1, 'conditions', 0, 0, 'left'], message: 'left' }] }
    const [nested, condition] = openIssues(steps, checked)
    expect(nested!.step).toBe((steps[1] as { then: WorkflowStep[] }).then[0])
    expect(nested).toMatchObject({ field: ['command'], message: REQUIRED })
    expect(condition!.step).toBe(steps[1])
    expect(condition!.field).toEqual(['conditions', 0, 0, 'left'])
  })

  it('keeps an issue on its step when steps before it are added, moved or removed', () => {
    const [a, b] = [bash('a', 'true'), bash('b')]
    const checked = { steps: structuredClone([a, b]), issues: [{ path: [1, 'command'], message: REQUIRED }] }
    for (const steps of [[bash('new'), a, b], [b, a], [b], [gate([b])]]) {
      expect(openIssues(steps, checked).map(i => i.step)).toEqual([b])
    }
    expect(openIssues([a], checked)).toEqual([])
  })

  it('drops an issue as soon as its value changes, and no other', () => {
    const steps = [bash('a'), bash('b')]
    const checked = { steps: structuredClone(steps), issues: [0, 1].map(i => ({ path: [i, 'command'], message: REQUIRED })) }
    ;(steps[0] as { command: string }).command = 'n'
    expect(openIssues(steps, checked).map(i => i.step)).toEqual([steps[1]])
  })

  it('drops an issue about the whole workflow once a step is there', () => {
    const checked = { steps: [], issues: [{ path: [], message: 'Add at least one step' }] }
    expect(openIssues([], checked)).toEqual([{ step: null, field: [], message: 'Add at least one step' }])
    expect(openIssues([bash('a')], checked)).toEqual([])
  })
})

describe('stepPristine', () => {
  it('ends with the first edit the server can refuse, the timeout and retry included', () => {
    const step = makeStep('http', [])
    expect(stepPristine({ ...step, label: 'Ping', continueOnError: true })).toBe(true)
    expect(stepPristine({ ...step, timeoutSeconds: 99_999 })).toBe(false)
    expect(stepPristine({ ...step, retry: { attempts: 99 } } as never)).toBe(false)
  })
})
