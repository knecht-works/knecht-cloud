import { describe, expect, it } from 'vitest'
import type { Step } from '#shared/utils/workflow'
import { buildStatusMap, type RunStepRowLike } from '~/utils/step-status'

// Fixture: bash(a) → if(cond) { then: [bash(b), bash(c)], else: [bash(d)] } → bash(e)
function ifTree(): Step[] {
  return [
    { type: 'bash', command: 'a', id: 'a' },
    {
      type: 'if',
      id: 'cond',
      conditions: [],
      then: [
        { type: 'bash', command: 'b', id: 'b' },
        { type: 'bash', command: 'c', id: 'c' },
      ],
      else: [{ type: 'bash', command: 'd', id: 'd' }],
    },
    { type: 'bash', command: 'e', id: 'e' },
  ]
}

// Fixture: loop(lp) { steps: [bash(child)] } → bash(after)
function loopTree(): Step[] {
  return [
    { type: 'loop', id: 'lp', items: '3', steps: [{ type: 'bash', command: 'x', id: 'child' }] },
    { type: 'bash', command: 'y', id: 'after' },
  ]
}

function row(stepId: string, status: RunStepRowLike['status']): RunStepRowLike {
  return { stepId, status }
}

function statusOf(map: Map<string, { status: string }>, id: string) {
  return map.get(id)?.status
}

describe('buildStatusMap', () => {
  it('shows a cancelled run grey: the interrupted step and the row still running are cancelled, the rest skipped', () => {
    const map = buildStatusMap(ifTree(), { status: 'cancelled' }, [row('a', 'success'), row('cond', 'running'), row('b', 'cancelled')])
    expect(statusOf(map, 'a')).toBe('done')
    expect(statusOf(map, 'cond')).toBe('cancelled')
    expect(statusOf(map, 'b')).toBe('cancelled')
    expect(statusOf(map, 'c')).toBe('skipped')
    expect(statusOf(map, 'e')).toBe('skipped')
  })

  it('aggregates loop iterations: running wins, then failed, and counts runs', () => {
    const running = buildStatusMap(loopTree(), { status: 'running' }, [
      row('lp', 'running'),
      row('child', 'failed'),
      row('child', 'success'),
      row('child', 'running'),
    ])
    expect(running.get('child')).toEqual({ status: 'running', runs: 3 })

    const failed = buildStatusMap(loopTree(), { status: 'failed' }, [
      row('lp', 'failed'),
      row('child', 'success'),
      row('child', 'failed'),
    ])
    expect(failed.get('child')).toEqual({ status: 'error', runs: 2 })
  })

  it('shows a step a run retry ran again by its latest attempt', () => {
    const map = buildStatusMap(loopTree(), { status: 'running' }, [
      { ...row('lp', 'failed'), replacedByRetry: true },
      { ...row('child', 'failed'), replacedByRetry: true },
      row('lp', 'running'),
      row('child', 'success'),
    ])
    expect(map.get('lp')).toEqual({ status: 'running' })
    expect(map.get('child')).toEqual({ status: 'done', runs: 1 })
  })

  it('skips a loop body that never ran and keeps it pending while the loop runs', () => {
    const zeroIterations = buildStatusMap(loopTree(), { status: 'running' }, [
      row('lp', 'success'),
      row('after', 'running'),
    ])
    expect(statusOf(zeroIterations, 'child')).toBe('skipped')
    expect(zeroIterations.get('child')?.runs).toBeUndefined()

    const stillRunning = buildStatusMap(loopTree(), { status: 'running' }, [row('lp', 'running')])
    expect(statusOf(stillRunning, 'child')).toBe('pending')
  })
})
