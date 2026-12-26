import { requireProject } from '#server/stores/projects'
import { assertDevServerConfig, projectConfigSchema } from '#server/utils/project-config'
import { projectSetup, testSetup } from '#server/utils/project-setup'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireMember } from '#server/utils/member-session'
import { createError, defineEventHandler, readBody } from 'h3'

const bodySchema = projectConfigSchema.pick({ envVars: true, bootCommands: true, phpVersion: true, nodeVersion: true, packageManager: true, database: true, devServer: true, previewPort: true })

export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  const result = bodySchema.safeParse(await readBody(event) ?? {})
  if (!result.success) zodBadRequest(result.error, 'Invalid project config')
  assertDevServerConfig({ ...project, ...result.data })
  const user = await requireMember(event)
  if (!project.setup) throw createError({ statusCode: 409, statusMessage: 'This project is set up already.' })

  await testSetup(project, result.data, user.login)
  return projectSetup(requireProject(project.id))
})
