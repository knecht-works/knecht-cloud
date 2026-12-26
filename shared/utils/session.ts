import { isActiveStatus, isEndedEarly } from './run'

export const ENV_STATES = ['down', 'up', 'stopped', 'archived'] as const
export type EnvState = (typeof ENV_STATES)[number]

// code: a checkout in a lightweight container. preview: booted by a ddev-start step. Only ever grows.
export const SESSION_TIERS = ['code', 'preview'] as const
export type SessionTier = (typeof SESSION_TIERS)[number]

export const ENV_TRANSITIONS = ['waiting', 'booting', 'stopping', 'rebooting', 'restoring', 'archiving', 'expiring'] as const
export type EnvTransition = (typeof ENV_TRANSITIONS)[number]

const CANCELLABLE: EnvTransition[] = ['waiting', 'booting', 'rebooting', 'restoring']

export function cancellable(operation: EnvTransition | null): boolean {
  return !!operation && CANCELLABLE.includes(operation)
}

// none: code only. booting: the current run boots it. ready: it booted, whether or not it is up right now.
// unfinished: the last run ended before it booted. lost: it booted once, but only the code came back from an archive.
export type PreviewState = 'none' | 'booting' | 'ready' | 'unfinished' | 'lost'

// In the order the dashboard lists them.
export const SESSION_ACTIONS = ['cancelRun', 'runAgain', 'retry', 'cancel', 'terminal', 'ide', 'stop', 'archive', 'start', 'startPreview', 'replaceDbBase', 'followup'] as const
export type SessionAction = (typeof SESSION_ACTIONS)[number]

// Asked of one run. Everything else is asked of the session.
const RUN_ACTIONS = ['cancelRun', 'runAgain', 'retry'] as const
export type RunAction = (typeof RUN_ACTIONS)[number]
const PRIMARY_ACTIONS = ['runAgain', 'retry', 'start', 'startPreview'] as const
export type PrimaryAction = (typeof PRIMARY_ACTIONS)[number]
export type SessionOnlyAction = Exclude<SessionAction, RunAction>

function isRunAction(action: SessionAction): action is RunAction {
  return RUN_ACTIONS.some(a => a === action)
}

export interface RunFacts {
  status: string
  kind: 'workflow' | 'mention'
  workflowId: number | null
  hasSteps: boolean
  sessionStart: boolean
  // Steps completed before, so a retry goes on with the files they left.
  resumes: boolean
}

export interface SessionFacts {
  envState: EnvState
  operation: EnvTransition | null
  preview: PreviewState
  hasCheckout: boolean
  // The session has queued or running work.
  working: boolean
  currentRun: RunFacts
}

const DURING_OPERATION: SessionAction[] = ['cancelRun', 'cancel', 'followup']
const DURING_WORK: SessionAction[] = [...DURING_OPERATION, 'terminal', 'ide']

// Both are null when the action is allowed, else the reason the user reads. The dashboard offers from them and the endpoints refuse with their reason.
export function runActionRefusal(action: RunAction, run: RunFacts, session: SessionFacts): string | null {
  return runRefusal(action, run, session) ?? busyRefusal(action, session)
}

export function sessionActionRefusal(action: SessionOnlyAction, session: SessionFacts): string | null {
  return envRefusal(action, session) ?? busyRefusal(action, session)
}

function busyRefusal(action: SessionAction, session: SessionFacts): string | null {
  if (session.operation && !DURING_OPERATION.includes(action)) return 'The environment is changing right now. Wait for it to finish.'
  if (session.working && !DURING_WORK.includes(action)) return 'Something is running in this session. Wait for it to finish or cancel it first.'
  return null
}

function runRefusal(action: RunAction, run: RunFacts, session: SessionFacts): string | null {
  switch (action) {
    case 'cancelRun':
      return isActiveStatus(run.status) ? null : 'The run already finished.'
    case 'runAgain':
      if (!isEndedEarly(run.status)) return 'Only failed or cancelled runs can be run again.'
      if (run.kind === 'mention') return 'A mention run cannot be run again. Mention Knecht on the thread again instead.'
      return run.workflowId === null ? 'This run has no workflow to run again.' : null
    case 'retry':
      if (!isEndedEarly(run.status)) return 'Only failed or cancelled runs can be retried.'
      if (run.kind === 'mention') return 'A mention run cannot be retried. Mention Knecht on the thread again instead.'
      if (run.sessionStart) return 'This run only starts the session. Start the environment instead.'
      if (!run.hasSteps) return 'This run has no steps to resume. Run the workflow again.'
      // The run brings an archived checkout back itself.
      if (!run.resumes || session.envState === 'archived') return null
      return session.hasCheckout ? null : 'The session\'s checkout is gone, so it cannot resume. Run the workflow again.'
  }
}

// The session's own start never got through, so starting the environment means finishing that run.
export function startUnfinished({ currentRun, preview }: Pick<SessionFacts, 'currentRun' | 'preview'>): boolean {
  return isEndedEarly(currentRun.status) && currentRun.sessionStart && preview !== 'ready'
}

function envRefusal(action: SessionOnlyAction, session: SessionFacts): string | null {
  const { envState, preview } = session
  switch (action) {
    case 'followup':
      // Active work boots the environment itself, and the message waits behind it.
      return envState === 'down' && !session.working ? 'The environment is gone. Run the workflow again to continue the conversation.' : null
    case 'cancel':
      if (!cancellable(session.operation)) return 'There is nothing to cancel.'
      return session.working ? 'The environment is changing for the work in this session. Cancel that work instead.' : null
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
      if (envState === 'up') return preview === 'lost' || (preview === 'unfinished' && startUnfinished(session)) ? null : 'The environment is already running.'
      return envState === 'down' && !startUnfinished(session) ? 'No environment left. Run the workflow again.' : null
    case 'startPreview':
      return previewStartRefusal(envState, preview)
    case 'replaceDbBase':
      return preview === 'ready' && envState !== 'down' ? null : 'This session has no database.'
  }
}

function previewStartRefusal(envState: EnvState, preview: PreviewState): string | null {
  switch (preview) {
    case 'none':
      return null
    case 'ready':
      return 'This session already has a preview.'
    case 'booting':
      return 'The preview of this session is booting already.'
    case 'unfinished':
      return 'The last run of this session boots its preview. Start or retry that one instead.'
    case 'lost':
      return envState === 'down'
        ? 'The environment of this session is gone. Start a new session to get a preview.'
        : 'This session had a preview before. Start the environment to bring it back.'
  }
}

export function sessionActions(session: SessionFacts): { actions: SessionAction[], primaryAction: PrimaryAction | null } {
  const allowed = (action: SessionAction) => !(isRunAction(action)
    ? runActionRefusal(action, session.currentRun, session)
    : sessionActionRefusal(action, session))
  const actions = SESSION_ACTIONS.filter(action => allowed(action) && (action !== 'stop' || session.envState === 'up'))
  // The one next step: finish the last run, else bring the environment back, else boot the preview it never had. Everything else waits in the menu.
  // Run again resets the checkout, so it comes first and a retry is offered beside it.
  const primaryAction = PRIMARY_ACTIONS.find(a => actions.includes(a)) ?? null
  return { actions, primaryAction }
}
