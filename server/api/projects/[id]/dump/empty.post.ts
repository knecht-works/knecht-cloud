import { z } from 'zod'
import { requireProject } from '#server/stores/projects'
import { emptyDumpTables } from '#server/daemon/db-base'
import { currentDumpFile, currentDumpTables } from '#server/utils/current-dump'
import { projectDetail } from '#server/utils/project-detail'
import { defineEventHandler, readBody, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

const bodySchema = z.object({ tables: z.array(z.string()) })

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid selection of tables' })
  }
  const selected = [...new Set(result.data.tables)]
  if (!selected.length) throw createError({ statusCode: 400, statusMessage: 'Select at least one table to empty.' })

  const tables = (await currentDumpTables(requireProject(id)))?.tables
  // Read after the scan, which takes its time on a large dump: an import may have started meanwhile.
  const project = requireProject(id)
  const dump = currentDumpFile(project)
  if (!dump || !tables) throw createError({ statusCode: 404, statusMessage: 'This project has no database dump.' })
  if (project.dbBuild?.state === 'running' && (project.dbBuild.from === 'session' || project.dbEmptyTables)) {
    throw createError({ statusCode: 409, statusMessage: 'The base database is already building.' })
  }

  const known = new Set([...tables.groups.flatMap(g => g.tables), ...tables.other].map(t => t.name))
  const unknown = selected.find(name => !known.has(name))
  if (unknown) throw createError({ statusCode: 422, statusMessage: `${unknown} is not a table of this dump.` })

  emptyDumpTables(id, selected)
  return projectDetail(requireProject(id))
})
