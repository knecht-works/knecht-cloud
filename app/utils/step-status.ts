import type { RunStatus, RunStepStatus } from '#shared/utils/status'
import type { Step } from '#shared/utils/workflow'
import type { RunStatusMeta, WorkflowStep } from '~/utils/dashboard'
import { RUN_STATUS_META } from '~/utils/dashboard'
import type { StepIssue } from '~/utils/workflow-steps'
import { workflowStepMeta } from '~/utils/workflow-steps'

export type StepStatus = 'idle' | 'selected' | 'done' | 'running' | 'error' | 'pending' | 'skipped' | 'cancelled'

export interface NodeStatus { status: StepStatus, runs?: number }

export interface RunStepRowLike {
  stepId: string
  status: RunStepStatus
  replacedByRetry?: boolean
}

export function buildStatusMap(
  steps: Step[],
  run: { status: RunStatus } | null,
  rows: RunStepRowLike[],
): Map<string, NodeStatus> {
  const map = new Map<string, NodeStatus>()
  if (!run) return map

  const byStep = new Map<string, RunStepRowLike[]>()
  for (const row of rows) {
    if (row.replacedByRetry) continue
    const bucket = byStep.get(row.stepId)
    if (bucket) bucket.push(row)
    else byStep.set(row.stepId, [row])
  }

  // A row still 'running' after a cancel is the step that has not noticed the abort yet.
  const fromRows = (stepRows: RunStepRowLike[]): StepStatus =>
    stepRows.some(r => r.status === 'running')
      ? (run.status === 'cancelled' ? 'cancelled' : 'running')
      : stepRows.some(r => r.status === 'cancelled')
        ? 'cancelled'
        : stepRows.some(r => r.status === 'failed') ? 'error' : 'done'

  const noRowStatus = (parentStatus: StepStatus, sealed: boolean): StepStatus =>
    sealed || parentStatus === 'done' || parentStatus === 'error' || parentStatus === 'skipped' || parentStatus === 'cancelled'
      ? 'skipped'
      : 'pending'

  const walkList = (list: Step[], parentStatus: StepStatus, otherBranchTaken: boolean, inLoop: boolean) => {
    for (const child of list) {
      const childRows = child.id ? byStep.get(child.id) : undefined
      const status = childRows ? fromRows(childRows) : noRowStatus(parentStatus, otherBranchTaken)
      visit(child, status, inLoop && childRows ? childRows.length : undefined)
    }
  }

  const visit = (step: Step, status: StepStatus, runs?: number) => {
    if (step.id) map.set(step.id, runs != null ? { status, runs } : { status })
    if (step.type === 'if') {
      const taken = (branch: Step[]) => branch.some(c => c.id != null && byStep.has(c.id))
      walkList(step.then, status, taken(step.else), false)
      walkList(step.else, status, taken(step.then), false)
    }
    else if (step.type === 'loop') {
      walkList(step.steps, status, false, true)
    }
  }

  for (const step of steps) {
    const stepRows = step.id ? byStep.get(step.id) : undefined
    visit(step, stepRows ? fromRows(stepRows) : (run.status === 'failed' || run.status === 'cancelled' ? 'skipped' : 'pending'))
  }
  return map
}

export const TREAT: Record<StepStatus, { border: string, bg: string, accent: string | null, dim?: boolean }> = {
  idle: { border: 'border-default has-[>[data-step-head]:hover]:border-accented', bg: 'bg-default', accent: null },
  selected: { border: 'border-accented', bg: 'bg-default', accent: null },
  done: { border: 'border-default has-[>[data-step-head]:hover]:border-accented', bg: 'bg-default', accent: 'bg-primary' },
  running: { border: 'border-transparent', bg: 'bg-(--status-orange-bg)', accent: 'bg-(--status-orange)' },
  error: { border: 'border-transparent', bg: 'bg-(--status-error-bg)', accent: 'bg-(--status-error)' },
  pending: { border: 'border-muted has-[>[data-step-head]:hover]:border-accented', bg: 'bg-default', accent: null, dim: true },
  skipped: { border: 'border-muted has-[>[data-step-head]:hover]:border-accented', bg: '', accent: null, dim: true },
  cancelled: { border: 'border-muted has-[>[data-step-head]:hover]:border-accented', bg: '', accent: null, dim: true },
}

export const STEP_STATUS_META: Partial<Record<StepStatus, RunStatusMeta>> = {
  running: RUN_STATUS_META.running,
  done: { ...RUN_STATUS_META.success, label: 'Done' },
  error: RUN_STATUS_META.failed,
  skipped: { dot: 'neutral', text: 'var(--text-dimmed)', label: 'Skipped' },
  cancelled: RUN_STATUS_META.cancelled,
}

export function issueSummary(r: { step: WorkflowStep, issues: StepIssue[] }): string {
  const first = r.issues[0]!
  const text = !first.step || first.step === r.step ? first.message : `${workflowStepMeta(first.step).label}: ${first.message}`
  return r.issues.length > 1 ? `${text} · +${r.issues.length - 1} more` : text
}
