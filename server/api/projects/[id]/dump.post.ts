import { requireProject } from '#server/stores/projects'
import { databaseEnv } from '#server/daemon/db-base'
import { importDump } from '#server/utils/dump-import'
import { projectDetail } from '#server/utils/project-detail'
import { receiveUpload } from '#server/utils/upload'
import { defineEventHandler, createError, getQuery } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)
  if (!databaseEnv(project).hasDb.value) {
    throw createError({ statusCode: 422, statusMessage: 'This environment has no database container.' })
  }

  const name = getQuery(event).name
  if (typeof name !== 'string' || !name) {
    throw createError({ statusCode: 400, statusMessage: 'No file provided' })
  }

  let received = false
  const rejected = await importDump(project, name, async path => received = await receiveUpload(event, path))
  if (rejected) throw createError({ statusCode: 422, statusMessage: rejected })
  if (!received) return null
  return projectDetail(requireProject(id))
})
