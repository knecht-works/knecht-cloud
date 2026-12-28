import { z } from 'zod'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { answerRequests, openRequests } from '#server/stores/agent-requests'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireMember } from '#server/utils/member-session'
import { defineEventHandler, readBody } from 'h3'

const bodySchema = z.object({
  answers: z.array(z.object({
    id: z.string(),
    value: z.string().trim().min(1, 'Enter an answer').max(5000, 'Keep the answer under 5000 characters').regex(/^[^\0]+$/, 'Enter an answer without control characters'),
  })).min(1),
})

// POST /api/sessions/:id/answers → answers what the agent asked with knecht-ask. It goes on once nothing is open.
export default defineEventHandler(async (event) => {
  const sessionId = requireIntParam(event)
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success) zodBadRequest(body.error, 'Invalid answer')
  const { login } = await requireMember(event)
  answerRequests(sessionId, body.data.answers, login)
  dispatchRuns()
  return { requests: openRequests(sessionId) }
})
