import { archiveExpiresAt } from '#server/daemon/envs'
import { actionFacts } from '#server/utils/session-actions'
import { getRunView, latestSessionPrUrl } from '#server/stores/runs'
import { getProject } from '#server/stores/projects'
import { gitProvider } from '#server/git'
import { withSessionEnv, withSessionObjects } from '#server/utils/run-view'
import { actionRefusal, bootUnfinished, sessionActions } from '#shared/utils/run'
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
  const facts = actionFacts(run)
  return {
    ...view,
    branchUrl,
    envTransition: facts.operation,
    previewLost: facts.previewLost,
    ...sessionActions(facts),
    followupRefusal: actionRefusal('followup', facts),
    bootUnfinished: bootUnfinished(facts),
    sessionPrUrl: latestSessionPrUrl(run.sessionId),
    archiveExpiresAt: archiveExpiresAt(run.sessionId),
  }
})
