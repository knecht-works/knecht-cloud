import { archiveEnv } from '#server/daemon/envs'
import { requireAction } from '#server/utils/session-actions'
import { withRunSessionEnv } from '#server/utils/run-view'
import { requireRun } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const { id, sessionId } = requireAction(requireIntParam(event), 'archive')
  await archiveEnv(sessionId, { byHand: true })
  return withRunSessionEnv(requireRun(id))
})
