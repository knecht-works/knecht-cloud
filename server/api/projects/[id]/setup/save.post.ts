import { z } from 'zod'
import { requireProject } from '#server/stores/projects'
import { projectDetail } from '#server/utils/project-detail'
import { saveSetup } from '#server/utils/project-setup'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { SETUP_TARGETS } from '#shared/utils/setup'
import { defineEventHandler, readBody } from 'h3'

const bodySchema = z.object({ target: z.enum(SETUP_TARGETS) })

export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) zodBadRequest(result.error, 'Invalid save target')

  await saveSetup(project, result.data.target)
  return projectDetail(requireProject(project.id))
})
