import { replaceDbBaseWithSession } from '#server/daemon/db-base'
import { requireSession } from '#server/stores/sessions'
import { sessionHasActiveWork } from '#server/utils/sessions'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

// A copy can outlast the timeout of a proxy in front of Knecht, so only one that fails right away is answered here:
// the project settings and a toast report how the rest ends.
const EARLY_FAILURE_MS = 2000

export default defineEventHandler(async (event) => {
  const session = requireSession(requireIntParam(event))
  // The copy pauses the database, which a running step may be using.
  if (sessionHasActiveWork(session.id)) {
    throw createError({ statusCode: 409, statusMessage: 'The session still has work running.' })
  }
  try {
    await Promise.race([replaceDbBaseWithSession(session.id), new Promise(resolve => setTimeout(resolve, EARLY_FAILURE_MS))])
  }
  catch (e) {
    throw createError({ statusCode: 422, statusMessage: (e as Error).message })
  }
  return { ok: true }
})
