import { createError, defineEventHandler, readBody } from 'h3'
import { requireProject } from '#server/stores/projects'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { assertDevServerConfig, setupSettingsSchema } from '#server/utils/project-config'
import { projectDetail } from '#server/utils/project-detail'
import { saveSetup } from '#server/utils/project-setup'

// POST /api/projects/:id/setup/save → the user takes the settings the agent found, as edited in the form.
export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  const body = setupSettingsSchema.safeParse(await readBody(event) ?? {})
  if (!body.success) zodBadRequest(body.error, 'Invalid project config')
  assertDevServerConfig({ ...project, ...body.data })
  if (!project.setup?.settings) throw createError({ statusCode: 409, statusMessage: 'The setup is not finished yet.' })
  return projectDetail(saveSetup(project, body.data))
})
