import { COMPOSITE_CHILD_KEYS, deriveStepId, flattenSteps, isComposite, STEP_META_KEYS, stepIds, type WorkflowIssue } from '#shared/utils/workflow'
import type { RegisteredStepDef, StepMeta, StepVar } from '~/utils/steps/define'
import { ddevStartStep } from '~/utils/steps/ddev-start'
import { bashStep } from '~/utils/steps/bash'
import { aiStep } from '~/utils/steps/ai'
import { jsStep } from '~/utils/steps/js'
import { httpStep } from '~/utils/steps/http'
import { linkCheckStep } from '~/utils/steps/link-check'
import { ifStep } from '~/utils/steps/if'
import { loopStep } from '~/utils/steps/loop'
import { createBranchStep } from '~/utils/steps/create-branch'
import { createCommitStep } from '~/utils/steps/create-commit'
import { createPrStep } from '~/utils/steps/create-pr'
import { commentPrStep } from '~/utils/steps/comment-pr'
import { replaceDbBaseStep } from '~/utils/steps/replace-db-base'
import type { WorkflowStep } from '~/utils/dashboard'
import { STEP_KIND_COLOR } from '~/utils/dashboard'

export type { RegisteredStepDef, StepField, StepMeta, StepVar } from '~/utils/steps/define'

// Registry order is the library order in the UI.
const DEF_BY_TYPE: { [T in WorkflowStep['type']]: RegisteredStepDef<T> } = {
  'ddev-start': ddevStartStep,
  'bash': bashStep,
  'ai': aiStep,
  'js': jsStep,
  'http': httpStep,
  'link-check': linkCheckStep,
  'if': ifStep,
  'loop': loopStep,
  'create-branch': createBranchStep,
  'create-commit': createCommitStep,
  'create-pr': createPrStep,
  'comment-pr': commentPrStep,
  'replace-db-base': replaceDbBaseStep,
}

export const STEP_DEFS: RegisteredStepDef[] = Object.values(DEF_BY_TYPE)

export function stepDefFor(type: string): RegisteredStepDef | undefined {
  return STEP_DEFS.find(d => d.type === type)
}

export function stepDef(type: WorkflowStep['type']): RegisteredStepDef {
  return DEF_BY_TYPE[type]
}

export function makeStep(type: WorkflowStep['type'], steps: WorkflowStep[]): WorkflowStep {
  const def = stepDef(type)
  return { ...def.make(), id: deriveStepId(def.label, stepIds(steps)) }
}

export function workflowStepMeta(step: WorkflowStep): StepMeta {
  const def = stepDef(step.type)
  const derived = def.meta?.(step) ?? {}
  return {
    icon: derived.icon ?? def.icon,
    kind: derived.kind ?? def.kind,
    label: step.label?.trim() || derived.label || def.label,
    detail: step.description?.trim() || derived.detail || '',
  }
}

const CONTEXT_VARS: StepVar[] = [
  { path: 'run.id', hint: 'This run\'s number' },
  { path: 'run.url', hint: 'Link to this run in the dashboard' },
  { path: 'project.name', hint: 'Repo name' },
  { path: 'project.owner', hint: 'Repo owner' },
  { path: 'project.fullName', hint: 'owner/name' },
  { path: 'project.defaultBranch', hint: 'The default branch' },
]

export const TRIGGER_VARS: StepVar[] = [
  { path: 'inputs.title', hint: 'Issue/PR/ticket or advisory title' },
  { path: 'inputs.body', hint: 'Issue/PR/ticket body, or the updates that close an advisory' },
  { path: 'inputs.identifier', hint: 'Issue/PR number, ticket key or advisory ids' },
  { path: 'inputs.url', hint: 'Link to the issue, PR, ticket or advisory' },
  { path: 'inputs.event', hint: 'e.g. pull_request, issues, or a ticket\'s created, assigned, labeled, entered' },
  { path: 'inputs.status', hint: 'open/closed, the ticket status, or the advisory severity' },
  { path: 'inputs.assignee', hint: 'Assignee as shown in the tool' },
  { path: 'inputs.labels', hint: 'Labels, or the packages to update: a list in Loop and If, "a, b" in text' },
  { path: 'inputs.author', hint: 'Who opened it' },
]

export interface VarGroup {
  label: string
  color: string
  vars: StepVar[]
}

export function varPathParts(path: string): [string, string] {
  const at = path.lastIndexOf('.')
  return [path.slice(0, at + 1), path.slice(at + 1)]
}

export function stepOutputGroup(step: WorkflowStep): VarGroup | null {
  const def = stepDef(step.type)
  const outputs = [...def.outputs, ...(def.dynamicOutputs?.(step) ?? [])]
  if (!outputs.length || !step.id) return null
  const meta = workflowStepMeta(step)
  return {
    label: meta.label,
    color: STEP_KIND_COLOR[meta.kind],
    vars: outputs.map(v => ({ ...v, path: `steps.${step.id}.${v.path}` })),
  }
}

export const LOOP_VARS: VarGroup = {
  label: 'Loop',
  color: STEP_KIND_COLOR.flow,
  vars: [
    { path: 'loop.item', hint: 'The current item' },
    { path: 'loop.index', hint: 'The current index (0-based)' },
  ],
}

export function stepOutputGroups(steps: WorkflowStep[], index: number): VarGroup[] {
  const groups: VarGroup[] = []
  steps.slice(0, index).forEach((step) => {
    const group = stepOutputGroup(step)
    if (group) groups.push(group)
  })
  return groups
}

export function availableVars(steps: WorkflowStep[], index: number): VarGroup[] {
  return [...baseVarGroups(), ...stepOutputGroups(steps, index)]
}

export function baseVarGroups(): VarGroup[] {
  return [
    { label: 'Context', color: STEP_KIND_COLOR.trigger, vars: CONTEXT_VARS },
    { label: 'Trigger event', color: STEP_KIND_COLOR.trigger, vars: TRIGGER_VARS },
  ]
}

export interface StepIssue {
  step: WorkflowStep | null
  field: WorkflowIssue['path']
  message: string
}

function locateIssue(steps: WorkflowStep[], path: WorkflowIssue['path']): Pick<StepIssue, 'step' | 'field'> {
  const [index, ...field] = path
  const step = typeof index === 'number' ? steps[index] : undefined
  if (!step) return { step: null, field: path }
  const [branch, ...inner] = field
  const children = (COMPOSITE_CHILD_KEYS as Record<string, readonly unknown[]>)[step.type]?.includes(branch)
    ? (step as unknown as Record<string, WorkflowStep[]>)[branch!]
    : undefined
  return children ? locateIssue(children, inner) : { step, field }
}

function valueJson(root: unknown, path: WorkflowIssue['path']): string | undefined {
  return JSON.stringify(path.reduce<unknown>((value, key) => (value as Record<string | number, unknown> | undefined)?.[key], root))
}

// The server's issues belong to the steps as they were saved, and the editor may be ahead of that.
// So they follow their step by id, and one whose value changed since waits for the next save.
export function openIssues(steps: WorkflowStep[], checked: { steps: WorkflowStep[], issues: WorkflowIssue[] }): StepIssue[] {
  const byId = new Map(flattenSteps(steps).map(s => [s.id, s]))
  return checked.issues.flatMap(({ path, message }) => {
    const { step: saved, field } = locateIssue(checked.steps, path)
    const step = saved ? byId.get(saved.id) : null
    if (step === undefined || valueJson(step ?? steps, field) !== valueJson(saved ?? checked.steps, field)) return []
    return [{ step, field, message }]
  })
}

export function stepPristine(step: WorkflowStep): boolean {
  const defaults = stepDef(step.type).make() as unknown as Record<string, unknown>
  const s = step as unknown as Record<string, unknown>
  const skip = new Set<string>([...STEP_META_KEYS.filter(key => key !== 'timeoutSeconds' && key !== 'retry'), ...(isComposite(step) ? COMPOSITE_CHILD_KEYS[step.type] : [])])
  for (const key of new Set([...Object.keys(defaults), ...Object.keys(s)])) {
    if (skip.has(key)) continue
    if (JSON.stringify(s[key] ?? null) !== JSON.stringify(defaults[key] ?? null)) return false
  }
  return true
}
