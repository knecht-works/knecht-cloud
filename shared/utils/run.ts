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

// In the order the dashboard lists them.
export const SESSION_ACTIONS = ['cancelRun', 'runAgain', 'retry', 'cancel', 'terminal', 'ide', 'stop', 'archive', 'reboot', 'restore', 'startPreview', 'bootPreview', 'replaceDbBase', 'followup'] as const
export type SessionAction = (typeof SESSION_ACTIONS)[number]

export interface ActionFacts {
  status: string
  kind: 'workflow' | 'mention'
  workflowId: number | null
  rolledBack: boolean
  hasSteps: boolean
  // Steps completed before, so a retry goes on with the files they left.
  resumes: boolean
  hasCheckout: boolean
  envState: EnvState
  operation: EnvTransition | null
  // The session has queued or running work.
  working: boolean
  // The session's latest run was cancelled with steps left. A cancelled mention is just a turn that ended.
  unfinished: boolean
  hasEnv: boolean
  previewReady: boolean
  previewLost: boolean
  // Every run of the session was cancelled before it finished: a reboot would bring back only a code workspace nobody used.
  neverBooted: boolean
}

// A session becomes a preview only once its boot finishes, so a stopped half-boot is retried, not rebooted.
export function bootUnfinished({ hasEnv, previewReady, previewLost }: Pick<ActionFacts, 'hasEnv' | 'previewReady' | 'previewLost'>): boolean {
  return hasEnv && !previewReady && !previewLost
}

const DURING_OPERATION: SessionAction[] = ['cancelRun', 'cancel', 'followup']
const DURING_WORK: SessionAction[] = [...DURING_OPERATION, 'terminal', 'ide']

// Null when the action is allowed, else the reason the user reads. The dashboard offers from this and the endpoints refuse with its reason.
export function actionRefusal(action: SessionAction, facts: ActionFacts): string | null {
  const refusal = stateRefusal(action, facts)
  if (refusal) return refusal
  if (facts.operation && !DURING_OPERATION.includes(action)) return 'The environment is changing right now. Wait for it to finish.'
  if (facts.working && !DURING_WORK.includes(action)) return 'Something is running in this session. Wait for it to finish or cancel it first.'
  return null
}

const LOST_PREVIEW: Record<EnvState, string> = {
  up: 'This session had a preview before. Boot it again to bring it back.',
  stopped: 'This session had a preview before. Reboot the environment to bring it back.',
  archived: 'This session had a preview before. Restore the environment to bring it back.',
  down: 'The environment of this session is gone. Start a new session to get a preview.',
}

function stateRefusal(action: SessionAction, facts: ActionFacts): string | null {
  const { status, kind, envState } = facts
  const ended = status === 'failed' || status === 'cancelled'
  switch (action) {
    case 'cancelRun':
      return isActiveStatus(status) ? null : 'The run already finished.'
    case 'runAgain':
      if (!ended) return 'Only failed or cancelled runs can be run again.'
      if (kind === 'mention') return 'A mention run cannot be run again. Mention Knecht on the thread again instead.'
      return facts.workflowId === null ? 'This run has no workflow to run again.' : null
    case 'retry':
      if (!ended) return 'Only failed or cancelled runs can be retried.'
      if (kind === 'mention') return 'A mention run cannot be retried. Mention Knecht on the thread again instead.'
      if (facts.rolledBack) return 'There is nothing to retry: the cancel put the session back as it was.'
      if (!facts.hasSteps) return 'This run has no steps to resume. Run the workflow again.'
      if (!facts.resumes) return null
      if (envState === 'archived') return 'The environment is archived. Restore it first, then retry.'
      return facts.hasCheckout ? null : 'The session\'s checkout is gone, so it cannot resume. Run the workflow again.'
    case 'followup':
      if (facts.unfinished) return 'The last run was cancelled. Retry it to continue the conversation.'
      // Active work boots the environment itself, and the message waits behind it.
      return envState === 'down' && !facts.working ? 'The environment is gone. Run the workflow again to continue the conversation.' : null
    case 'cancel':
      if (!cancellable(facts.operation)) return 'There is nothing to cancel.'
      return facts.working ? 'The environment is changing for the work in this session. Cancel that work instead.' : null
    case 'terminal':
    case 'ide':
      return envState === 'up' ? null : 'The environment is not running. Boot or reboot it first.'
    // In any state: containers a state no longer accounts for must stay stoppable.
    case 'stop':
      return null
    case 'archive':
      if (envState === 'up') return 'Stop the environment first, that is what exports its database.'
      return envState === 'stopped' ? null : 'Only a stopped environment can be archived.'
    case 'reboot':
      if (envState === 'down') return 'No environment left. Run the workflow again.'
      if (envState !== 'stopped') return 'Only a stopped environment can be rebooted.'
      if (bootUnfinished(facts)) return 'The boot of this session did not finish. Retry the run instead.'
      return facts.neverBooted && !facts.previewLost ? 'This session was cancelled before it had an environment to reboot.' : null
    case 'restore':
      return envState === 'archived' ? null : 'Only an archived environment can be restored.'
    case 'startPreview':
      if (facts.previewReady) return 'This session already has a preview.'
      if (facts.previewLost) return LOST_PREVIEW[envState]
      return facts.hasEnv ? 'The run of this session boots its preview. Retry that run if the boot failed.' : null
    case 'bootPreview':
      if (envState !== 'up') return 'The environment is not running. Boot or reboot it first.'
      return facts.previewLost ? null : 'The environment is already running.'
    case 'replaceDbBase':
      return facts.previewReady && envState !== 'down' ? null : 'This session has no database.'
  }
}

export function sessionActions(facts: ActionFacts): { actions: SessionAction[], primaryAction: SessionAction | null } {
  const actions = SESSION_ACTIONS.filter(action => !actionRefusal(action, facts) && (action !== 'stop' || facts.envState === 'up'))
  // Run again resets the checkout, so it comes first and a retry is offered beside it. A session's own boot only has the retry: it runs on top of its work.
  const primaryAction = actions.find(a => a === 'runAgain' || a === 'retry')
    ?? (facts.rolledBack && actions.includes('startPreview') && !actions.includes('restore') ? 'startPreview' : null)
  return { actions, primaryAction }
}

// A run that only boots the preview leaves nothing to finish once cancelled: the cancel put the session back as it was.
// A workflow's run is retried even when it only boots: its boot step carries the workflow's own commands.
export function runRolledBack(run: { status: string, workflowId: number | null, steps: Step[] | null }): boolean {
  return run.status === 'cancelled' && run.workflowId === null && (run.steps ?? []).every(s => s.type === 'ddev-start')
}

// The env belongs to the session, so every run in it shows the env once one
// exists. Only while nothing is booted yet does the run's own boot step count,
// and not once the run is cancelled: the cancel put the session back as it was.
export function runHasEnv(tier: SessionTier, steps: Step[] | null | undefined, cancelled = false): boolean {
  return tier === 'preview' || (!cancelled && stepsInclude(steps ?? [], 'ddev-start'))
}
