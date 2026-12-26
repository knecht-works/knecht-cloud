import { stepsInclude, type Step } from './workflow'

export const ENV_STATES = ['down', 'up', 'stopped', 'archived'] as const
export type EnvState = (typeof ENV_STATES)[number]

// code: a checkout in a lightweight container. preview: booted by a ddev-start step. Drops back to code only while the preview's database is gone.
export const SESSION_TIERS = ['code', 'preview'] as const
export type SessionTier = (typeof SESSION_TIERS)[number]

// A run or turn with work ahead of it, as opposed to 'running' alone: something executes right now.
export const ACTIVE_STATUSES = ['queued', 'running'] as const

export function isActiveStatus(status: string | null | undefined): boolean {
  return ACTIVE_STATUSES.some(s => s === status)
}

export type RunDiagnosis
  = | { state: 'pending' }
    | { state: 'done', summary: string, steps: { id: number, stepId: string, label: string }[] }

export const ENV_TRANSITIONS = ['waiting', 'booting', 'stopping', 'rebooting', 'restoring', 'archiving', 'expiring'] as const
export type EnvTransition = (typeof ENV_TRANSITIONS)[number]

const CANCELLABLE: EnvTransition[] = ['waiting', 'booting', 'rebooting', 'restoring']

export function cancellable(operation: EnvTransition | null): boolean {
  return !!operation && CANCELLABLE.includes(operation)
}

export type EnvAction = 'terminal' | 'ide' | 'stop' | 'archive' | 'reboot' | 'restore' | 'startPreview' | 'bootPreview' | 'replaceDbBase' | 'cancel'

export interface EnvActionInput {
  envState: EnvState
  operation: EnvTransition | null
  // A run or follow-up of the session is executing.
  working: boolean
  hasEnv: boolean
  previewReady: boolean
  previewLost: boolean
  // Every run of the session was cancelled before it finished: a reboot would bring back only a code workspace nobody used.
  neverBooted?: boolean
}

// A session becomes a preview only once its boot finishes, so a stopped half-boot is retried, not rebooted.
export function bootUnfinished({ hasEnv, previewReady, previewLost }: Pick<EnvActionInput, 'hasEnv' | 'previewReady' | 'previewLost'>): boolean {
  return hasEnv && !previewReady && !previewLost
}

// What the dashboard offers for a session's environment. While an operation runs, at most its cancel: anything else would only queue.
// A run's own operation is cancelled with the run.
export function envActions(input: EnvActionInput): EnvAction[] {
  const { envState, operation, working, hasEnv, previewLost } = input
  if (operation) return cancellable(operation) && !working ? ['cancel'] : []
  const unfinished = bootUnfinished(input)
  const actions: EnvAction[] = []
  if (envState === 'up') actions.push('terminal', 'ide')
  if (envState === 'up' && !working) actions.push('stop')
  if (envState === 'stopped' && !working) actions.push('archive')
  if (envState === 'stopped' && !working && !unfinished && !input.neverBooted) actions.push('reboot')
  if (envState === 'archived' && !working) actions.push('restore')
  if (!hasEnv && !previewLost && !working) actions.push('startPreview')
  if (envState === 'up' && previewLost && !working) actions.push('bootPreview')
  if (input.previewReady && envState !== 'down' && !working) actions.push('replaceDbBase')
  return actions
}

export type SessionAction = EnvAction | 'cancelRun' | 'runAgain' | 'retry' | 'resume'

export interface SessionActionInput extends EnvActionInput {
  status: string
  kind: 'workflow' | 'mention'
  workflowId: number | null
  rolledBack: boolean
}

export function sessionActions(input: SessionActionInput): { actions: SessionAction[], primaryAction: SessionAction | null } {
  const env = envActions(input)
  const run: SessionAction[] = []
  if (isActiveStatus(input.status)) run.push('cancelRun')
  const retryable = !input.operation && input.kind !== 'mention' && (input.status === 'failed' || (input.status === 'cancelled' && !input.rolledBack))
  // Run again would reset the checkout, and a session's own boot runs on top of its work.
  if (retryable) run.push(...(input.workflowId === null ? ['retry' as const] : ['runAgain' as const, 'resume' as const]))
  const primaryAction = run.find(a => a === 'runAgain' || a === 'retry')
    ?? (input.rolledBack && env.includes('startPreview') && !env.includes('restore') ? 'startPreview' : null)
  return { actions: [...run, ...env], primaryAction }
}

// A run that only boots the preview leaves nothing to finish once cancelled: the cancel put the session back as it was.
// A workflow's run is retried even when it only boots: its boot step carries the workflow's own commands.
export function runRolledBack(run: { status: string, workflowId: number | null, steps: Step[] | null }): boolean {
  return run.status === 'cancelled' && run.workflowId === null && (run.steps ?? []).every(s => s.type === 'ddev-start')
}

// A cancelled workflow run is retried to finish its steps first. A cancelled mention is just a turn that ended.
export function cancelledRunBlocksFollowups(run: { status: string, kind: 'workflow' | 'mention', workflowId: number | null, steps: Step[] | null }): boolean {
  return run.status === 'cancelled' && run.kind !== 'mention' && !runRolledBack(run)
}

// The env belongs to the session, so every run in it shows the env once one
// exists. Only while nothing is booted yet does the run's own boot step count,
// and not once the run is cancelled: the cancel put the session back as it was.
export function runHasEnv(tier: SessionTier, steps: Step[] | null | undefined, cancelled = false): boolean {
  return tier === 'preview' || (!cancelled && stepsInclude(steps ?? [], 'ddev-start'))
}
