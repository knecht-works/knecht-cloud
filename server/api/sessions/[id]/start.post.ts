import { reviveEnv } from '#server/daemon/envs'
import { OperationCancelled, SessionGone } from '#server/daemon/session-env'
import { requireSessionAction } from '#server/utils/session-actions'
import { queueEnvStart } from '#server/utils/session-runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const current = requireSessionAction(requireIntParam(event), 'start')
  if (queueEnvStart(current)) return { ok: true }

  try {
    await reviveEnv(current.session.id)
  }
  catch (e) {
    // Someone cancelled or deleted it on purpose: not a failure to report.
    if (!(e instanceof SessionGone || e instanceof OperationCancelled)) throw e
  }
  return { ok: true }
})
