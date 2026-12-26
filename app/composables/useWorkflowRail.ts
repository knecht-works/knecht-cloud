import type { InjectionKey, Ref } from 'vue'
import type { WorkflowStep } from '~/utils/dashboard'
import type { NodeStatus } from '~/utils/step-status'
import type { StepIssue } from '~/utils/workflow-steps'

export interface RailCtx {
  editable: Ref<boolean>
  /** Tracked by step OBJECT, not id. */
  openSteps: Ref<Set<WorkflowStep>>
  toggleStep: (step: WorkflowStep) => void
  addStep: (type: WorkflowStep['type'], list?: WorkflowStep[]) => void
  root: Ref<WorkflowStep[]>
  statuses: Ref<Map<string, NodeStatus>>
  issues: Ref<StepIssue[]>
}

export const RAIL_CTX = Symbol('rail-ctx') as InjectionKey<RailCtx>
