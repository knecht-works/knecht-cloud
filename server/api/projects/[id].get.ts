import { backfillFrameworks } from '#server/utils/framework'
import { projectDetail } from '#server/utils/project-detail'
import { requireProject } from '#server/stores/projects'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const project = requireProject(requireIntParam(event))
  backfillFrameworks([project])
  return projectDetail(project)
})
