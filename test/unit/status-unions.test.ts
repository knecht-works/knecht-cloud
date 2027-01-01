import { describe, expect, it } from 'vitest'
import { turnRetryRefusal } from '#shared/utils/followup'
import { currentRun, isActiveStatus, isEndedEarly } from '#shared/utils/run'
import { computeRunStats } from '#shared/utils/run-stats'
import { runActionRefusal, startUnfinished, type RunFacts, type SessionFacts } from '#shared/utils/session'
import { looksAtPage } from '#shared/utils/setup'
import { ITEM_STATUSES, RUN_STATUSES, RUN_STEP_STATUSES, TURN_STATUSES, type ItemStatus, type RunStatus } from '#shared/utils/status'
import { buildDiagnosisPrompt } from '#server/utils/run-diagnosis'
import { buildStatusMap } from '~/utils/step-status'

// A status the database could hold that no union names, so the types have to be talked past.
const UNKNOWN = 'paused' as never

const RUN = [...RUN_STATUSES, UNKNOWN]
const STEP = [...RUN_STEP_STATUSES, UNKNOWN]
const TURN = [...TURN_STATUSES, UNKNOWN]
const ITEM = [...ITEM_STATUSES, UNKNOWN]

function by<S extends string, T>(statuses: readonly S[], of: (status: S) => T): Record<string, T> {
  return Object.fromEntries(statuses.map(status => [status, of(status)]))
}

describe('every run status', () => {
  it('is active only while work is ahead', () => {
    expect(by(RUN, isActiveStatus)).toEqual({ queued: true, running: true, success: false, failed: false, cancelled: false, paused: false })
    expect(isActiveStatus(null)).toBe(false)
    expect(isActiveStatus(undefined)).toBe(false)
  })

  it('ended early only when it failed or was cancelled', () => {
    expect(by(RUN, isEndedEarly)).toEqual({ queued: false, running: false, success: false, failed: true, cancelled: true, paused: false })
  })

  it('decides which run a session is about', () => {
    const run = (id: number, status: RunStatus, kind = 'workflow') => ({ id, status, kind })
    const ended = [run(5, 'success'), run(4, 'failed'), run(3, 'cancelled')]
    expect(currentRun(ended)?.id).toBe(5)
    expect(currentRun([run(7, 'queued'), run(6, 'queued'), ...ended])?.id).toBe(6)
    expect(currentRun([run(8, 'queued'), run(7, 'running', 'mention'), run(6, 'running'), ...ended])?.id).toBe(6)
    expect(currentRun([run(8, 'queued'), run(7, 'running', 'mention'), ...ended])?.id).toBe(7)
    expect(currentRun([run(9, UNKNOWN), ...ended])?.id).toBe(9)
    expect(currentRun([run(9, UNKNOWN), run(8, 'queued')])?.id).toBe(8)
    expect(currentRun([run(5, 'success'), run(4, UNKNOWN)])?.id).toBe(5)
    expect(currentRun([])).toBeUndefined()
  })

  it('decides what a run can be asked to do', () => {
    const facts = (status: RunStatus): SessionFacts => {
      const run: RunFacts = { status, kind: 'workflow', workflowId: 1, hasSteps: true, sessionStart: false, resumes: false }
      return { envState: 'up', operation: null, preview: 'ready', hasCheckout: true, working: false, currentRun: run }
    }
    const refusal = (action: 'cancelRun' | 'runAgain' | 'retry') => by(RUN, (status) => {
      const session = facts(status)
      return runActionRefusal(action, session.currentRun, session)
    })
    const finished = 'The run already finished.'
    const again = 'Only failed or cancelled runs can be run again.'
    const retried = 'Only failed or cancelled runs can be retried.'
    expect(refusal('cancelRun')).toEqual({ queued: null, running: null, success: finished, failed: finished, cancelled: finished, paused: finished })
    expect(refusal('runAgain')).toEqual({ queued: again, running: again, success: again, failed: null, cancelled: null, paused: again })
    expect(refusal('retry')).toEqual({ queued: retried, running: retried, success: retried, failed: null, cancelled: null, paused: retried })
  })

  it('leaves a session start unfinished only when it ended early', () => {
    const unfinished = by(RUN, status => startUnfinished({
      currentRun: { status, kind: 'workflow', workflowId: null, hasSteps: true, sessionStart: true, resumes: false },
      preview: 'unfinished',
    }))
    expect(unfinished).toEqual({ queued: false, running: false, success: false, failed: true, cancelled: true, paused: false })
  })

  it('counts in the stats by how it ended', () => {
    const now = new Date(2026, 9, 14, 15, 0)
    const at = new Date(2026, 9, 14, 10, 0)
    const stats = by(RUN, (status) => {
      const { days, total, rate, duration } = computeRunStats([{ status, trigger: 'manual', createdAt: at, startedAt: at, finishedAt: new Date(at.getTime() + 60_000) }], now)
      return { ...days.at(-1), total, rate: rate.value, duration: duration.value }
    })
    const open = { success: 0, failed: 0, total: 1, rate: null, duration: null }
    expect(stats).toEqual({
      queued: open,
      running: open,
      success: { success: 1, failed: 0, total: 1, rate: 100, duration: 60 },
      failed: { success: 0, failed: 1, total: 1, rate: 0, duration: null },
      cancelled: open,
      paused: open,
    })
  })

  it('shows a step without a row as pending, or as skipped once the run ended early', () => {
    const shown = by(RUN, status => buildStatusMap([{ type: 'bash', command: 'a', id: 'a' }], { status }, []).get('a')?.status)
    expect(shown).toEqual({ queued: 'pending', running: 'pending', success: 'pending', failed: 'skipped', cancelled: 'skipped', paused: 'pending' })
  })

  it('shows a step still running as cancelled only in a cancelled run', () => {
    const shown = by(RUN, status => buildStatusMap([{ type: 'bash', command: 'a', id: 'a' }], { status }, [{ stepId: 'a', status: 'running' }]).get('a')?.status)
    expect(shown).toEqual({ queued: 'running', running: 'running', success: 'running', failed: 'running', cancelled: 'cancelled', paused: 'running' })
  })
})

describe('every step status', () => {
  it('shows on the step of a running run', () => {
    const shown = by(STEP, status => buildStatusMap([{ type: 'bash', command: 'a', id: 'a' }], { status: 'running' }, [{ stepId: 'a', status }]).get('a')?.status)
    expect(shown).toEqual({ running: 'running', success: 'done', failed: 'error', cancelled: 'cancelled', paused: 'done' })
  })

  it('reaches the diagnosis prompt as it is', () => {
    const overview = by(STEP, (status) => {
      const step = { id: 1, stepId: 's', type: 'bash', status, error: null, params: null, iteration: null, attempt: 1 }
      return buildDiagnosisPrompt({ id: 1, workflow: 'w', workflowId: 1, steps: [step] }, new Map()).split('\n').at(-1)
    })
    expect(overview).toEqual({
      running: '- [1] s (bash): running',
      success: '- [1] s (bash): success',
      failed: '- [1] s (bash): failed',
      cancelled: '- [1] s (bash): cancelled',
      paused: '- [1] s (bash): paused',
    })
  })
})

describe('every turn status', () => {
  it('can be retried only when it failed, and not as a workflow step', () => {
    const only = 'Only a failed turn can be retried.'
    expect(by(TURN, status => turnRetryRefusal({ status, origin: 'dashboard' }))).toEqual({ queued: only, running: only, success: only, failed: null, paused: only })
    expect(by(TURN, status => turnRetryRefusal({ status, origin: 'workflow' }))).toEqual({ queued: only, running: only, success: only, failed: 'A workflow step is retried with its run.', paused: only })
  })

  it('is active only while work is ahead', () => {
    expect(by(TURN_STATUSES, isActiveStatus)).toEqual({ queued: true, running: true, success: false, failed: false })
  })
})

describe('every item status', () => {
  it('counts as a look at the page only once the tool call completed', () => {
    const looks = (status: ItemStatus | null) => looksAtPage({ status, text: 'browser_navigate', input: null })
    expect(by(ITEM, looks)).toEqual({ pending: false, in_progress: false, completed: true, failed: false, paused: false })
    expect(looks(null)).toBe(false)
  })
})
