import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createError } from 'h3'
import type { Run, Session } from '#server/db/schema'
import { envTransition, lostPreviews } from '#server/daemon/envs'
import { sessionCheckoutDir } from '#server/utils/storage'
import { requireSession, sessionHasActiveWork } from '#server/stores/sessions'
import { currentSessionRun, requireRun } from '#server/stores/runs'
import { lastMessageTimes } from '#server/stores/followups'
import { resumePoint, resumePoints } from '#server/stores/run-steps'
import { isActiveStatus, isEndedEarly, runKind, type WorkState } from '#shared/utils/run'
import { runActionRefusal, sessionActionRefusal, type PreviewState, type RunAction, type RunFacts, type SessionFacts, type SessionOnlyAction } from '#shared/utils/session'
import { stepsInclude } from '#shared/utils/workflow'

type StateRun = Pick<Run, 'id' | 'sessionId' | 'status' | 'finishedAt' | 'startedAt' | 'createdAt'>
type FactsRun = StateRun & Pick<Run, 'kind' | 'workflowId' | 'steps'>

// By run.
export function workStates(runs: StateRun[]): Map<number, WorkState> {
  const messages = lastMessageTimes(runs.map(r => r.sessionId))
  const state = ({ status, sessionId, finishedAt, startedAt, createdAt }: StateRun): WorkState => {
    if (isActiveStatus(status)) return status
    const messageAt = messages.get(sessionId)
    // Times are whole seconds, and a message that waited behind the run starts in the second the run ends.
    const wentOn = !!messageAt && messageAt >= (finishedAt ?? startedAt ?? createdAt)
    return isEndedEarly(status) && !wentOn ? status : 'settled'
  }
  return new Map(runs.map(r => [r.id, state(r)]))
}

// By session, for many at once: the list of sessions asks for all of them on every change.
export function previewStates(sessions: { session: Pick<Session, 'id' | 'tier'>, current: Pick<Run, 'id' | 'steps'>, state: WorkState }[]): Map<number, PreviewState> {
  const lost = lostPreviews(sessions.map(s => s.session))
  const booting = sessions.filter(s => s.state !== 'settled').map(s => s.current).filter(run => !!run.steps && stepsInclude(run.steps, 'ddev-start'))
  const resume = resumePoints(booting.map(run => run.id))
  // A boot step behind the point a retry goes on from was skipped by its `if`.
  const bootAhead = ({ id, steps }: Pick<Run, 'id' | 'steps'>) => {
    const at = resume.get(id)
    return !!at && stepsInclude(steps!.slice(at.fromIndex), 'ddev-start')
  }
  const preview = ({ session, current, state }: (typeof sessions)[number]): PreviewState => {
    if (session.tier === 'preview') return 'ready'
    if (lost.has(session.id)) return 'lost'
    if (!bootAhead(current)) return 'none'
    return isActiveStatus(state) ? 'booting' : 'unfinished'
  }
  return new Map(sessions.map(s => [s.session.id, preview(s)]))
}

function runFacts(run: FactsRun): RunFacts {
  return {
    state: workStates([run]).get(run.id)!,
    kind: runKind(run),
    hasSteps: !!run.steps,
    resumes: resumePoint(run.id).fromIndex > 0,
  }
}

export function sessionFacts(session: Session, current: FactsRun): SessionFacts {
  const currentRun = runFacts(current)
  return {
    envState: session.envState,
    operation: envTransition(session.id),
    preview: previewStates([{ session, current, state: currentRun.state }]).get(session.id)!,
    hasCheckout: existsSync(join(sessionCheckoutDir(session.id), '.git')),
    working: sessionHasActiveWork(session.id),
    currentRun,
  }
}

export interface CurrentSession { session: Session, run: Run, facts: SessionFacts }

export function requireSessionFacts(sessionId: number): CurrentSession {
  const session = requireSession(sessionId)
  const run = currentSessionRun(sessionId)
  if (!run) throw createError({ statusCode: 409, statusMessage: 'This session has no run yet.' })
  return { session, run, facts: sessionFacts(session, run) }
}

// Every endpoint behind an action starts with one of these two, so it refuses exactly what the dashboard does not offer.
export function requireRunAction(runId: number, action: RunAction): Run {
  const run = requireRun(runId)
  refuse(runActionRefusal(action, runFacts(run), requireSessionFacts(run.sessionId).facts))
  return run
}

export function requireSessionAction(sessionId: number, action: SessionOnlyAction): CurrentSession {
  const current = requireSessionFacts(sessionId)
  refuse(sessionActionRefusal(action, current.facts))
  return current
}

function refuse(refusal: string | null): void {
  if (refusal) throw createError({ statusCode: 409, statusMessage: refusal })
}
