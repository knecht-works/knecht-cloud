import { requireProject } from '#server/stores/projects'
import { uploadState, uploadTables } from '#server/utils/dump-upload'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const project = requireProject(requireIntParam(event))
  const upload = uploadState(project)
  if (!upload) throw createError({ statusCode: 404, statusMessage: 'No uploaded dump waits for its import.' })
  return { ...upload, tables: uploadTables(project) }
})
