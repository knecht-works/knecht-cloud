import { requireProject } from '#server/stores/projects'
import { projectDetail } from '#server/utils/project-detail'
import { saveSetup } from '#server/utils/project-setup'
import { requireIntParam } from '#server/utils/http'
import { defineEventHandler } from 'h3'

export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  await saveSetup(project)
  return projectDetail(requireProject(project.id))
})
