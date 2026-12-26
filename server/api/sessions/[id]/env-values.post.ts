import { z } from 'zod'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { answerEnvRequests, openEnvRequests } from '#server/stores/env-requests'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireMember } from '#server/utils/member-session'
import { requireSessionAction } from '#server/utils/session-actions'
import { ENV_KEY_PATTERN } from '#shared/utils/env'
import { defineEventHandler, readBody } from 'h3'

const bodySchema = z.object({
  values: z.array(z.object({
    key: z.string().regex(ENV_KEY_PATTERN, 'Not the name of an env variable'),
    value: z.string().regex(/^[^\r\n\0]+$/, 'Enter a value on one line'),
  })).min(1),
})

export default defineEventHandler(async (event) => {
  const sessionId = requireIntParam(event)
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success) zodBadRequest(body.error, 'Invalid values')
  const member = await requireMember(event)
  requireSessionAction(sessionId, 'followup')
  answerEnvRequests(sessionId, body.data.values, member.login)
  dispatchRuns()
  return { envRequests: openEnvRequests(sessionId) }
})
