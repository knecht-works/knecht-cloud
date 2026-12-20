import { requireProject, setProjectDbState } from '#server/stores/projects'
import { startDbBaseBuild } from '#server/daemon/db-base'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { emptyingFailed } from '#shared/utils/dump-tables'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)
  if (!project.dbDumpPath) {
    throw createError({ statusCode: 422, statusMessage: 'This project has no database dump to build from.' })
  }
  if (project.dbBuild?.state === 'running') {
    throw createError({ statusCode: 409, statusMessage: 'The base database is already building.' })
  }
  // After a failed emptying the user asks for the dump as it is. A retry of a failed import keeps the selection.
  if (emptyingFailed(project.dbBuild)) setProjectDbState(id, { dbEmptyTables: null })
  return startDbBaseBuild(id)
})
