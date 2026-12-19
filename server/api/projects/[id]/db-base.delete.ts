import { requireProject } from '#server/stores/projects'
import { cancelDbBaseBuild } from '#server/daemon/db-base'
import { projectDetail } from '#server/utils/project-detail'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  requireProject(id)
  cancelDbBaseBuild(id)
  return projectDetail(requireProject(id))
})
