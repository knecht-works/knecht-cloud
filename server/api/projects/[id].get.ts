import { backfillFrameworks } from '#server/utils/framework'
import { projectDetail } from '#server/utils/project-detail'
import { requireProject } from '#server/stores/projects'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  await backfillFrameworks([project])
  return projectDetail(project)
})
