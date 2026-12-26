import { cancelFollowupWork } from '#server/daemon/followups'
import { requireSession } from '#server/stores/sessions'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const session = requireSession(requireIntParam(event))
  if (!cancelFollowupWork({ sessionId: session.id })) {
    throw createError({ statusCode: 409, statusMessage: 'No follow-up is running' })
  }
  return { cancelled: true }
})
