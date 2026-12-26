import { dispatchRuns, startFollowupNow } from '#server/daemon/dispatcher'
import { requireSessionAction } from '#server/utils/session-actions'
import { emitLive } from '#server/utils/live'
import { followupView } from '#server/utils/transcript'
import { requireSession, sessionHasActiveWork } from '#server/stores/sessions'
import { getFollowup, requeueFollowup } from '#server/stores/followups'
import { deleteAgentItems } from '#server/stores/agent-items'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { turnRetryRefusal } from '#shared/utils/followup'

// The failed turn is reused as is (prompt, model, attachments): its transcript starts over.
export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  const followup = getFollowup(id)
  if (!followup) throw createError({ statusCode: 404, statusMessage: 'Follow-up not found' })
  const refusal = turnRetryRefusal(followup)
  if (refusal) throw createError({ statusCode: 409, statusMessage: refusal })
  // The turn goes on in the session like a new message, whichever of its runs it was sent on.
  requireSessionAction(followup.sessionId, 'followup')
  const session = requireSession(followup.sessionId)
  const busy = sessionHasActiveWork(session.id)

  deleteAgentItems({ followupIds: [id] })
  requeueFollowup(id)
  const view = followupView(id)!
  emitLive({ type: 'followup-reset', sessionId: session.id, followup: view })

  if (session.envState === 'up' && !busy) startFollowupNow(id)
  else dispatchRuns()

  return view
})
