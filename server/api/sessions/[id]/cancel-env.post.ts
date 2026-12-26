import { cancelOperation } from '#server/daemon/session-env'
import { requireSessionAction } from '#server/utils/session-actions'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const { sessionId } = requireSessionAction(requireIntParam(event), 'cancel')
  return { cancelled: cancelOperation(sessionId) }
})
