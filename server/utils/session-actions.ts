import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createError } from 'h3'
import type { Run } from '#server/db/schema'
import { envTransition, previewLost } from '#server/daemon/envs'
import { sessionCheckoutDir } from '#server/utils/storage'
import { requireSession, sessionHasActiveWork } from '#server/stores/sessions'
import { latestSessionRun, requireRun, sessionFinishedARun } from '#server/stores/runs'
import { listFollowupIds } from '#server/stores/followups'
import { resumePoint } from '#server/stores/run-steps'
import { actionRefusal, runHasEnv, runRolledBack, type ActionFacts, type SessionAction } from '#shared/utils/run'

// What a run can do is asked of that run, what its session can do of the session's latest run, so every run answers alike.
export function actionFacts(run: Pick<Run, 'id' | 'sessionId' | 'status' | 'kind' | 'workflowId' | 'steps'>): ActionFacts {
  const { id: sessionId, envState, tier } = requireSession(run.sessionId)
  const latest = latestSessionRun(sessionId)!
  return {
    status: run.status,
    kind: run.kind,
    workflowId: run.workflowId,
    rolledBack: runRolledBack(run),
    hasSteps: !!run.steps,
    resumes: resumePoint(run.id).fromIndex > 0,
    hasCheckout: existsSync(join(sessionCheckoutDir(sessionId), '.git')),
    envState,
    operation: envTransition(sessionId),
    working: sessionHasActiveWork(sessionId),
    unfinished: latest.status === 'cancelled' && latest.kind !== 'mention' && !runRolledBack(latest),
    hasEnv: runHasEnv(tier, latest.steps, latest.status === 'cancelled'),
    previewReady: tier === 'preview',
    previewLost: previewLost(sessionId),
    neverBooted: tier === 'code' && !sessionFinishedARun(sessionId) && !listFollowupIds({ sessionId }).length,
  }
}

// Every endpoint behind a session action starts with this, so it refuses exactly what the dashboard does not offer.
export function requireAction(runId: number, action: SessionAction): Run {
  const run = requireRun(runId)
  const refusal = actionRefusal(action, actionFacts(run))
  if (refusal) throw createError({ statusCode: 409, statusMessage: refusal })
  return run
}

export function requireSessionAction(sessionId: number, action: SessionAction): Run {
  const run = latestSessionRun(requireSession(sessionId).id)
  if (!run) throw createError({ statusCode: 409, statusMessage: 'This session has no run yet.' })
  return requireAction(run.id, action)
}
