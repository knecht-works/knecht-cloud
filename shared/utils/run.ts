import type { RunStatus, TurnStatus } from './status'
import type { Step } from './workflow'

// A run or turn with work ahead of it, as opposed to 'running' alone: something executes right now.
export const ACTIVE_STATUSES = ['queued', 'running'] as const

export function isActiveStatus(status: RunStatus | TurnStatus | WorkState | null | undefined): status is (typeof ACTIVE_STATUSES)[number] {
  return ACTIVE_STATUSES.some(s => s === status)
}

export function isEndedEarly(status: RunStatus | WorkState): status is 'failed' | 'cancelled' {
  return status === 'failed' || status === 'cancelled'
}

// Where a run leaves its session, as opposed to how the run itself ended: one that failed or was cancelled
// is settled once the session went on with a message, unless that one failed or was cancelled as well.
export type WorkState = Exclude<RunStatus, 'success'> | 'settled'

export type RunDiagnosis
  = | { state: 'pending' }
    | { state: 'done', summary: string, steps: { id: number, stepId: string, label: string }[] }

// session-start: it only boots or checks out, no workflow is behind it.
// task: work of its own without a workflow to run again: the workflow was deleted since, or there never was one, as for a security fix.
export type RunKind = 'workflow' | 'mention' | 'session-start' | 'task'

export function runKind(run: { workflowId: number | null, kind: 'workflow' | 'mention', steps: Step[] | null }): RunKind {
  if (run.kind === 'mention') return 'mention'
  if (run.workflowId !== null) return 'workflow'
  return run.steps?.every(s => s.type === 'ddev-start') ? 'session-start' : 'task'
}

// The run a session is about right now: the one that runs, else the next to start, else the newest. Takes the runs newest first.
// A mention's run stays 'running' between two of its turns, so a run of the runner beside it is the one at work.
export function currentRun<R extends { status: RunStatus, kind: string }>(runs: R[]): R | undefined {
  return runs.find(r => r.status === 'running' && r.kind !== 'mention')
    ?? runs.find(r => r.status === 'running')
    ?? runs.findLast(r => r.status === 'queued')
    ?? runs[0]
}
