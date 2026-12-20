import { requireProject, setProjectDbState } from '#server/stores/projects'
import { startDbBaseBuild } from '#server/daemon/db-base'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)
  if (!project.dbDumpPath) {
    throw createError({ statusCode: 422, statusMessage: 'This project has no database dump to build from.' })
  }
  if (project.dbBuild?.state === 'running') {
    throw createError({ statusCode: 409, statusMessage: 'The base database is already building.' })
  }
  // Asked for by the user: the dump is imported as it is, without the tables an earlier attempt was to empty.
  setProjectDbState(id, { dbEmptyTables: null })
  return startDbBaseBuild(id)
})
