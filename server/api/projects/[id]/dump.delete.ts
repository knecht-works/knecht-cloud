import { setProjectDump, requireProject } from '#server/stores/projects'
import { dropDbBase } from '#server/daemon/db-base'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { removeFile } from '#server/utils/storage'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)

  if (project.dbDumpPath) removeFile(project.dbDumpPath)

  dropDbBase(id)
  return setProjectDump(id, null)
})
