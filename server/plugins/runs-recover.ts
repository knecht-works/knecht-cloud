import { handBackObject } from '#server/integrations/assignee'
import { getProject } from '#server/stores/projects'
import { CUT_SHORT_BY_RESTART, getSessionRow } from '#server/stores/sessions'
import { appendRunLog, clearPendingDiagnoses, failInterruptedRuns } from '#server/stores/runs'
import { failInterruptedSteps } from '#server/stores/run-steps'
import { failInterruptedFollowups } from '#server/stores/followups'
import { defineNitroPlugin } from 'nitropack/runtime'

export default defineNitroPlugin(() => {
  const interrupted = failInterruptedRuns('\n✗ Interrupted by a daemon restart\n')

  failInterruptedSteps(CUT_SHORT_BY_RESTART)

  failInterruptedFollowups(CUT_SHORT_BY_RESTART)

  clearPendingDiagnoses()

  for (const run of interrupted) {
    const session = getSessionRow(run.sessionId)
    const project = session && getProject(session.projectId)
    if (session && project) void handBackObject(session, run.id, project, text => appendRunLog(run.id, text))
  }
})
