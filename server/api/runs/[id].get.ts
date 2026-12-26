import { archiveExpiresAt, envTransition, previewLost } from '#server/daemon/envs'
import { sessionHasActiveWork } from '#server/stores/sessions'
import { getRunView, latestSessionPrUrl, sessionFinishedARun } from '#server/stores/runs'
import { listFollowupIds } from '#server/stores/followups'
import { getProject } from '#server/stores/projects'
import { gitProvider } from '#server/git'
import { withSessionEnv, withSessionObjects } from '#server/utils/run-view'
import { bootUnfinished, sessionActions } from '#shared/utils/run'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)

  const run = getRunView(id)

  if (!run) {
    throw createError({ statusCode: 404, statusMessage: 'Run not found' })
  }

  const project = getProject(run.projectId)
  const branchUrl = project && run.branch ? gitProvider(project).branchUrl(project, run.branch) : null
  const [withObjects] = withSessionObjects([run])
  const view = withSessionEnv(withObjects!)
  const operation = envTransition(run.sessionId)
  const lost = previewLost(run.sessionId)
  const env = { envState: view.envState, operation, working: sessionHasActiveWork(run.sessionId), hasEnv: view.hasEnv, previewReady: view.tier === 'preview', previewLost: lost, neverBooted: view.tier === 'code' && !sessionFinishedARun(run.sessionId) && !listFollowupIds({ sessionId: run.sessionId }).length }
  return { ...view, branchUrl, envTransition: operation, previewLost: lost, ...sessionActions({ ...env, status: view.status, kind: view.kind, workflowId: view.workflowId, rolledBack: view.rolledBack }), bootUnfinished: bootUnfinished(env), sessionPrUrl: latestSessionPrUrl(run.sessionId), archiveExpiresAt: archiveExpiresAt(run.sessionId) }
})
