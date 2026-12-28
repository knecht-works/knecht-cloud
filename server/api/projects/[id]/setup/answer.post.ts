import { z } from 'zod'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireMember } from '#server/utils/member-session'
import { answerQuestion, projectSetup } from '#server/utils/project-setup'
import { requireProject } from '#server/stores/projects'
import { defineEventHandler, readBody } from 'h3'

const bodySchema = z.object({
  id: z.number().int(),
  answer: z.string().trim().min(1, 'Enter an answer').max(5000, 'Keep the answer under 5000 characters'),
})

// POST /api/projects/:id/setup/answer → answers a question of the agent, which goes on once nothing is open.
export default defineEventHandler(async (event) => {
  const { id } = requireProject(requireIntParam(event))
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success) zodBadRequest(body.error, 'Invalid answer')
  const { login } = await requireMember(event)
  answerQuestion(id, body.data.id, body.data.answer, login)
  return projectSetup(requireProject(id))
})
