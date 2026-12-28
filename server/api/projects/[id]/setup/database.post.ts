import { z } from 'zod'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireMember } from '#server/utils/member-session'
import { acceptDatabase, projectSetup } from '#server/utils/project-setup'
import { requireProject } from '#server/stores/projects'
import { defineEventHandler, readBody } from 'h3'

const bodySchema = z.object({ id: z.number().int() })

// POST /api/projects/:id/setup/database → saves the database the agent proposed as the one of the project.
export default defineEventHandler(async (event) => {
  const { id } = requireProject(requireIntParam(event))
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success) zodBadRequest(body.error, 'Invalid question')
  const { login } = await requireMember(event)
  await acceptDatabase(id, body.data.id, login)
  return projectSetup(requireProject(id))
})
