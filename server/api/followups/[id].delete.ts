import { removeQueuedFollowup } from '#server/daemon/followups'
import { getFollowup } from '#server/stores/followups'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  const row = getFollowup(id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Follow-up not found' })
  if (row.status !== 'queued') throw createError({ statusCode: 409, statusMessage: 'Only a queued message can be removed' })

  return { removed: removeQueuedFollowup(id) }
})
