import { requireProject } from '#server/stores/projects'
import { clearUploadFailure, importingUpload } from '#server/daemon/db-base'
import { discardUpload } from '#server/utils/dump-upload'
import { projectDetail } from '#server/utils/project-detail'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)
  if (importingUpload(project.dbBase)) {
    throw createError({ statusCode: 409, statusMessage: 'The uploaded dump is being imported. Cancel the import first.' })
  }
  discardUpload(id)
  clearUploadFailure(id)
  return projectDetail(requireProject(id))
})
