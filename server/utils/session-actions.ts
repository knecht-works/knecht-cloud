import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createError } from 'h3'
import type { Run, Session } from '#server/db/schema'
import { envTransition, lostPreviews } from '#server/daemon/envs'
import { sessionCheckoutDir } from '#server/utils/storage'
import { requireSession, sessionHasActiveWork } from '#server/stores/sessions'
import { currentSessionRun, requireRun } from '#server/stores/runs'
import { resumePoint, resumePoints } from '#server/stores/run-steps'
import { isActiveStatus, isSessionStart } from '#shared/utils/run'
import { runActionRefusal, sessionActionRefusal, type PreviewState, type RunAction, type RunFacts, type SessionFacts, type SessionOnlyAction } from '#shared/utils/session'
import { stepsInclude } from '#shared/utils/workflow'

type FactsRun = Pick<Run, 'id' | 'status' | 'kind' | 'workflowId' | 'steps'>

// By session, for many at once: the list of sessions asks for all of them on every change.
export function previewStates(sessions: { session: Pick<Session, 'id' | 'tier'>, current: FactsRun }[]): Map<number, PreviewState> {
  const lost = lostPreviews(sessions.map(s => s.session))
  const booting = sessions.map(s => s.current).filter(run => run.status !== 'success' && !!run.steps && stepsInclude(run.steps, 'ddev-start'))
  const resume = resumePoints(booting.map(run => run.id))
  // A boot step behind the point a retry goes on from was skipped by its `if`.
  const bootAhead = ({ id, steps }: FactsRun) => {
    const at = resume.get(id)
    return !!at && stepsInclude(steps!.slice(at.fromIndex), 'ddev-start')
  }
  const state = ({ session, current }: (typeof sessions)[number]): PreviewState => {
    if (session.tier === 'preview') return 'ready'
    if (lost.has(session.id)) return 'lost'
    if (!bootAhead(current)) return 'none'
    return isActiveStatus(current.status) ? 'booting' : 'unfinished'
  }
  return new Map(sessions.map(s => [s.session.id, state(s)]))
}

function runFacts(run: FactsRun): RunFacts {
  return {
    status: run.status,
    kind: run.kind,
    workflowId: run.workflowId,
    hasSteps: !!run.steps,
    sessionStart: isSessionStart(run),
    resumes: resumePoint(run.id).fromIndex > 0,
  }
}

export function sessionFacts(session: Session, current: FactsRun): SessionFacts {
  return {
    envState: session.envState,
    operation: envTransition(session.id),
    preview: previewStates([{ session, current }]).get(session.id)!,
    hasCheckout: existsSync(join(sessionCheckoutDir(session.id), '.git')),
    working: sessionHasActiveWork(session.id),
    currentRun: runFacts(current),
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
