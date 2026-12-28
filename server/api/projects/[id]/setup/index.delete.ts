import { defineEventHandler } from 'h3'
import { requireProject } from '#server/stores/projects'
import { requireIntParam } from '#server/utils/http'
import { skipSetup } from '#server/utils/project-setup'

export default defineEventHandler((event) => {
  skipSetup(requireProject(requireIntParam(event)))
  return { ok: true }
})
