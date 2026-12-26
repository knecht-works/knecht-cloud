import { cancelFollowupWork } from '#server/daemon/followups'
import { cancelRun, endRun, isRunExecuting } from '#server/daemon/runner'
import { cancelOperation } from '#server/daemon/session-env'
import { requireAction } from '#server/utils/session-actions'
import { dropEnvRequests } from '#server/stores/env-requests'
import { withRunSessionEnv } from '#server/utils/run-view'
import { cancelActiveRun, requireRun } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const run = requireAction(requireIntParam(event), 'cancelRun')
  const { id } = run

  if (run.kind === 'mention') cancelFollowupWork({ runId: id })
  else {
    cancelActiveRun(id)
    dropEnvRequests(run.sessionId, r => r.runId === id && r.followupId === null)
  }

  if (run.kind === 'workflow' && run.status === 'running') {
    cancelRun(id)
    // The restore or reboot the run waits for. A queued run waits for none: the operation belongs to whatever runs.
    cancelOperation(run.sessionId)
  }
  // A queued run has no executor to end it, unless the attempt before a retry still winds down.
  if (run.kind === 'workflow' && run.status === 'queued' && !isRunExecuting(id)) void endRun(id)
  return withRunSessionEnv(requireRun(id))
})
