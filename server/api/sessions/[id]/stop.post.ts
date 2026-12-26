import { stopEnv } from '#server/daemon/envs'
import { requireSessionAction } from '#server/utils/session-actions'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const { session } = requireSessionAction(requireIntParam(event), 'stop')
  await stopEnv(session.id, { byHand: true })
  return { ok: true }
})
