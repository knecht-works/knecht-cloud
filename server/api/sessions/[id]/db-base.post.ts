import { replaceDbBaseWithSession } from '#server/daemon/db-base'
import { requireSessionAction } from '#server/utils/session-actions'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

// A copy can outlast the timeout of a proxy in front of Knecht, so only one that fails right away is answered here:
// the project settings and a toast report how the rest ends.
const EARLY_FAILURE_MS = 2000

export default defineEventHandler(async (event) => {
  // Not while work runs: the copy pauses the database, which a step may be using.
  const { sessionId } = requireSessionAction(requireIntParam(event), 'replaceDbBase')
  try {
    await Promise.race([replaceDbBaseWithSession(sessionId), new Promise(resolve => setTimeout(resolve, EARLY_FAILURE_MS))])
  }
  catch (e) {
    throw createError({ statusCode: 422, statusMessage: (e as Error).message })
  }
  return { ok: true }
})
