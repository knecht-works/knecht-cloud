import { requireProject } from '#server/stores/projects'
import { skipSetup } from '#server/utils/project-setup'
import { requireIntParam } from '#server/utils/http'
import { defineEventHandler } from 'h3'

export default defineEventHandler(async (event) => {
  await skipSetup(requireProject(requireIntParam(event)))
  return { ok: true }
})
