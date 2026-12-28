import { createError, defineEventHandler, readBody } from 'h3'
import { requireProject } from '#server/stores/projects'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireMember } from '#server/utils/member-session'
import { assertDevServerConfig, setupSettingsSchema } from '#server/utils/project-config'
import { projectSetup, startSetup } from '#server/utils/project-setup'

// POST /api/projects/:id/setup → saves the settings and starts the agent in a preview session, or again in the same one.
export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  const body = setupSettingsSchema.safeParse(await readBody(event) ?? {})
  if (!body.success) zodBadRequest(body.error, 'Invalid project config')
  assertDevServerConfig({ ...project, ...body.data })
  const { login } = await requireMember(event)
  if (!project.setup) throw createError({ statusCode: 409, statusMessage: 'This project is set up already.' })
  startSetup(project, body.data, login)
  return projectSetup(requireProject(project.id))
})
