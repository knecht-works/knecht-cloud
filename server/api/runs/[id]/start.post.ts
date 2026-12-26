import { reviveEnv } from '#server/daemon/envs'
import { OperationCancelled, SessionGone } from '#server/daemon/session-env'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { actionFacts, requireAction } from '#server/utils/session-actions'
import { withRunSessionEnv } from '#server/utils/run-view'
import { latestSessionRun, requireRun, retryEndedRun } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const run = requireAction(requireIntParam(event), 'start')
  const { id, sessionId } = run

  if (actionFacts(run).startUnfinished) {
    retryEndedRun(latestSessionRun(sessionId)!.id)
    dispatchRuns()
    return withRunSessionEnv(requireRun(id))
  }

  try {
    await reviveEnv(sessionId)
  }
  catch (e) {
    // Someone cancelled or deleted it on purpose: not a failure to report.
    if (e instanceof SessionGone) return null
    if (!(e instanceof OperationCancelled)) throw e
  }

  return withRunSessionEnv(requireRun(id))
})
