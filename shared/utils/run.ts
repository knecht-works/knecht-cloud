import { stepsInclude, type Step } from './workflow'

export const ENV_STATES = ['down', 'up', 'stopped', 'archived'] as const
export type EnvState = (typeof ENV_STATES)[number]

// code: a checkout in a lightweight container. preview: booted by a ddev-start step. Only ever grows.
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
export const SESSION_ACTIONS = ['cancelRun', 'runAgain', 'retry', 'cancel', 'terminal', 'ide', 'stop', 'archive', 'start', 'startPreview', 'replaceDbBase', 'followup'] as const
export type SessionAction = (typeof SESSION_ACTIONS)[number]

export interface ActionFacts {
  status: string
  kind: 'workflow' | 'mention'
  workflowId: number | null
  hasSteps: boolean
  // The run only starts the session, no workflow is behind it.
  sessionStart: boolean
  // Steps completed before, so a retry goes on with the files they left.
  resumes: boolean
  hasCheckout: boolean
  envState: EnvState
  operation: EnvTransition | null
  // The session has queued or running work.
  working: boolean
  // The session's latest run was cancelled with steps left. A cancelled mention is just a turn that ended.
  unfinished: boolean
  // The session's latest run has a boot step: a retry boots the preview, a second run would only repeat it.
  latestBoots: boolean
  // The session's latest run is its own start and never got through.
  startUnfinished: boolean
  previewReady: boolean
  previewLost: boolean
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
      if (facts.sessionStart) return 'This run only starts the session. Start the environment instead.'
      if (!facts.hasSteps) return 'This run has no steps to resume. Run the workflow again.'
      // The run brings an archived checkout back itself.
      if (!facts.resumes || envState === 'archived') return null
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
      return envState === 'up' ? null : 'The environment is not running. Start it first.'
    // In any state: containers a state no longer accounts for must stay stoppable.
    case 'stop':
      return null
    case 'archive':
      if (envState === 'up') return 'Stop the environment first, that is what exports its database.'
      return envState === 'stopped' ? null : 'Only a stopped environment can be archived.'
    // Brings back what was there, from a stop, an archive or without the preview it had, or finishes a start that was cut short.
    case 'start':
      if (envState === 'up') return facts.previewLost || (facts.startUnfinished && facts.latestBoots) ? null : 'The environment is already running.'
      return envState === 'down' && !facts.startUnfinished ? 'No environment left. Run the workflow again.' : null
    case 'startPreview':
      if (facts.previewReady) return 'This session already has a preview.'
      if (facts.previewLost) {
        return envState === 'down'
          ? 'The environment of this session is gone. Start a new session to get a preview.'
          : 'This session had a preview before. Start the environment to bring it back.'
      }
      return facts.latestBoots ? 'The last run of this session boots its preview. Start or retry that one if it failed or was cancelled.' : null
    case 'replaceDbBase':
      return facts.previewReady && envState !== 'down' ? null : 'This session has no database.'
  }
}

export function sessionActions(facts: ActionFacts): { actions: SessionAction[], primaryAction: SessionAction | null } {
  const actions = SESSION_ACTIONS.filter(action => !actionRefusal(action, facts) && (action !== 'stop' || facts.envState === 'up'))
  // The one next step: finish the last run, else bring the environment back. Everything else waits in the menu.
  // Run again resets the checkout, so it comes first and a retry is offered beside it.
  const primaryAction = actions.find(a => a === 'runAgain' || a === 'retry' || a === 'start') ?? null
  return { actions, primaryAction }
}

export function isSessionStart(run: { workflowId: number | null, kind?: string, steps: Step[] | null }): boolean {
  return run.workflowId === null && run.kind !== 'mention' && !!run.steps?.every(s => s.type === 'ddev-start')
}

// The cancel put the session back as it was, so its chat goes on without a retry. A workflow's run has to finish first,
// even when it only boots: its boot step carries the workflow's own commands.
export function runRolledBack(run: { status: string, workflowId: number | null, steps: Step[] | null }): boolean {
  return run.status === 'cancelled' && isSessionStart(run)
}

// The env belongs to the session, so every run in it shows the env once one
// exists. Only while nothing is booted yet does the run's own boot step count,
// and not once the run is cancelled: the cancel put the session back as it was.
export function runHasEnv(tier: SessionTier, steps: Step[] | null | undefined, cancelled = false): boolean {
  return tier === 'preview' || (!cancelled && stepsInclude(steps ?? [], 'ddev-start'))
}
