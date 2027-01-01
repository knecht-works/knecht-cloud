import type { RunStatus, TurnStatus } from './status'
import type { Step } from './workflow'

// A run or turn with work ahead of it, as opposed to 'running' alone: something executes right now.
export const ACTIVE_STATUSES = ['queued', 'running'] as const

export function isActiveStatus(status: RunStatus | TurnStatus | null | undefined): boolean {
  return ACTIVE_STATUSES.some(s => s === status)
}

export function isEndedEarly(status: RunStatus): boolean {
  return status === 'failed' || status === 'cancelled'
}

export type RunDiagnosis
  = | { state: 'pending' }
    | { state: 'done', summary: string, steps: { id: number, stepId: string, label: string }[] }

// The run only starts its session, no workflow is behind it.
export function isSessionStart(run: { workflowId: number | null, kind?: string, steps: Step[] | null }): boolean {
  return run.workflowId === null && run.kind !== 'mention' && !!run.steps?.every(s => s.type === 'ddev-start')
}

// The run a session is about right now: the one that runs, else the next to start, else the newest. Takes the runs newest first.
// A mention's run stays 'running' between two of its turns, so a workflow that runs beside it is the one at work.
export function currentRun<R extends { status: RunStatus, kind: string }>(runs: R[]): R | undefined {
  return runs.find(r => r.status === 'running' && r.kind === 'workflow')
    ?? runs.find(r => r.status === 'running')
    ?? runs.findLast(r => r.status === 'queued')
    ?? runs[0]
}
