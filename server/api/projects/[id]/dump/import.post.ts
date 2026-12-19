import { z } from 'zod'
import { requireProject } from '#server/stores/projects'
import { importUpload } from '#server/daemon/db-base'
import { currentDumpFile, currentDumpTables, uploadTables, waitingUpload } from '#server/utils/dump-upload'
import { projectDetail } from '#server/utils/project-detail'
import { defineEventHandler, readBody, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

const bodySchema = z.object({
  tables: z.array(z.string()),
  source: z.enum(['upload', 'current']).default('upload'),
})

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid selection of tables' })
  }
  const selected = [...new Set(result.data.tables)]
  if (project.dbBase?.state === 'building') {
    throw createError({ statusCode: 409, statusMessage: 'The base database is already building.' })
  }

  let target
  let tables
  if (result.data.source === 'current') {
    if (!selected.length) throw createError({ statusCode: 400, statusMessage: 'Select at least one table to empty.' })
    target = currentDumpFile(project)
    if (!target) throw createError({ statusCode: 404, statusMessage: 'This project has no database dump.' })
    tables = (await currentDumpTables(project))?.tables ?? null
  }
  else {
    target = waitingUpload(id)
    if (!target) throw createError({ statusCode: 404, statusMessage: 'No uploaded dump waits for its import.' })
    tables = uploadTables(project)
    if (!tables) throw createError({ statusCode: 409, statusMessage: 'Knecht is still reading the dump.' })
  }
  if (!tables) throw createError({ statusCode: 404, statusMessage: 'Could not read the tables of the dump.' })

  const account = selected.find(name => tables.accounts.some(t => t.name === name))
  if (account) throw createError({ statusCode: 422, statusMessage: `${account} holds accounts and is never emptied.` })
  const known = new Set([...tables.groups.flatMap(g => g.tables), ...tables.other].map(t => t.name))
  const unknown = selected.find(name => !known.has(name))
  if (unknown) throw createError({ statusCode: 422, statusMessage: `${unknown} is not a table of this dump.` })

  importUpload(project, target, selected)
  return projectDetail(requireProject(id))
})
