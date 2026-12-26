import { reviveEnv } from '#server/daemon/envs'
import { OperationCancelled, SessionGone } from '#server/daemon/session-env'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { requireSessionAction } from '#server/utils/session-actions'
import { retryEndedRun } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { startUnfinished } from '#shared/utils/session'

export default defineEventHandler(async (event) => {
  const { session, run, facts } = requireSessionAction(requireIntParam(event), 'start')

  if (startUnfinished(facts)) {
    retryEndedRun(run.id)
    dispatchRuns()
    return { ok: true }
  }

  try {
    await reviveEnv(session.id)
  }
  catch (e) {
    // Someone cancelled or deleted it on purpose: not a failure to report.
    if (!(e instanceof SessionGone || e instanceof OperationCancelled)) throw e
  }
  return { ok: true }
})
