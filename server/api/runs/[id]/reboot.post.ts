import { reviveEnv } from '#server/daemon/envs'
import { OperationCancelled, SessionGone } from '#server/daemon/session-env'
import { requireAction } from '#server/utils/session-actions'
import { withRunSessionEnv } from '#server/utils/run-view'
import { requireSession } from '#server/stores/sessions'
import { requireRun } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const { envState } = requireSession(requireRun(id).sessionId)
  const { sessionId } = requireAction(id, envState === 'archived' ? 'restore' : envState === 'up' ? 'bootPreview' : 'reboot')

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
