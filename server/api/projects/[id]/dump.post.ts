import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { projectDetectedEnv, resolveEnv } from '#shared/utils/env-spec'
import { requireProject } from '#server/stores/projects'
import { clearUploadFailure, importingUpload, projectUsesPostgres } from '#server/daemon/db-base'
import { dumpRejection } from '#server/utils/dump'
import { keepUpload } from '#server/utils/dump-upload'
import { projectDetail } from '#server/utils/project-detail'
import { projectDumpDir, sanitizeFilename } from '#server/utils/storage'
import { receiveUpload } from '#server/utils/upload'
import { defineEventHandler, createError, getQuery } from 'h3'
import { requireIntParam } from '#server/utils/http'

const IMPORTING = 'The dump uploaded before is being imported. Cancel that import or wait for it.'

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)
  if (!resolveEnv(projectDetectedEnv(project.ddevEnv), project).hasDb.value) {
    throw createError({ statusCode: 422, statusMessage: 'This environment has no database container.' })
  }

  const name = getQuery(event).name
  if (typeof name !== 'string' || !name) {
    throw createError({ statusCode: 400, statusMessage: 'No file provided' })
  }
  if (importingUpload(project.dbBase)) throw createError({ statusCode: 409, statusMessage: IMPORTING })

  const fileName = sanitizeFilename(name)
  // Never under the name of the dump in use: that one stays until this one is imported.
  const uploaded = join(projectDumpDir(id), `${fileName}.uploaded`)
  if (!await receiveUpload(event, uploaded)) return null
  const rejected = await dumpRejection(uploaded, projectUsesPostgres(project))
  if (rejected) {
    rmSync(uploaded)
    throw createError({ statusCode: 422, statusMessage: rejected })
  }
  const current = requireProject(id)
  if (importingUpload(current.dbBase)) {
    rmSync(uploaded)
    throw createError({ statusCode: 409, statusMessage: IMPORTING })
  }

  keepUpload(current, uploaded, fileName)
  clearUploadFailure(id)
  return projectDetail(requireProject(id))
})
