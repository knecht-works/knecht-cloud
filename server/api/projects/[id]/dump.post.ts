import { renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { projectDetectedEnv, resolveEnv } from '#shared/utils/env-spec'
import { setProjectDump, requireProject } from '#server/stores/projects'
import { projectUsesPostgres, startDbBaseBuild } from '#server/daemon/db-base'
import { dumpRejection } from '#server/utils/dump'
import { projectDetail } from '#server/utils/project-detail'
import { projectDumpDir, sanitizeFilename } from '#server/utils/storage'
import { receiveUpload } from '#server/utils/upload'
import { defineEventHandler, createError, getQuery } from 'h3'
import { requireIntParam } from '#server/utils/http'

async function flushToDisk(path: string): Promise<void> {
  const file = await open(path, 'r+')
  try {
    await file.datasync()
  }
  finally {
    await file.close()
  }
}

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

  const filePath = join(projectDumpDir(id), sanitizeFilename(name))
  // Checked before it takes the name of the dump in use: a rejected upload must not replace that one.
  const uploaded = `${filePath}.uploaded`
  if (!await receiveUpload(event, uploaded)) return null
  // Otherwise ext4 writes the data out inside the rename that replaces the old dump, and the server stands still.
  await flushToDisk(uploaded)
  const rejected = await dumpRejection(uploaded, projectUsesPostgres(project))
  if (rejected) {
    rmSync(uploaded)
    throw createError({ statusCode: 422, statusMessage: rejected })
  }
  renameSync(uploaded, filePath)

  setProjectDump(id, filePath)
  startDbBaseBuild(id, true)
  return projectDetail(requireProject(id))
})
