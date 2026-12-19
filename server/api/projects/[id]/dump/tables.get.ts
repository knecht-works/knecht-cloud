import { requireProject } from '#server/stores/projects'
import { currentDumpTables } from '#server/utils/current-dump'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const project = requireProject(requireIntParam(event))
  const found = await currentDumpTables(project)
  if (!found) throw createError({ statusCode: 404, statusMessage: 'This project has no database dump.' })
  return found
})
