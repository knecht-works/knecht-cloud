import { z } from 'zod'
import { requireProject } from '#server/stores/projects'
import { importUpload } from '#server/daemon/db-base'
import { uploadTables, waitingUpload } from '#server/utils/dump-upload'
import { projectDetail } from '#server/utils/project-detail'
import { defineEventHandler, readBody, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

const bodySchema = z.object({ tables: z.array(z.string()) })

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid selection of tables' })
  }
  const selected = [...new Set(result.data.tables)]

  const upload = waitingUpload(id)
  if (!upload) throw createError({ statusCode: 404, statusMessage: 'No uploaded dump waits for its import.' })
  const tables = uploadTables(project)
  if (!tables) throw createError({ statusCode: 409, statusMessage: 'Knecht is still reading the dump.' })
  if (project.dbBase?.state === 'building') {
    throw createError({ statusCode: 409, statusMessage: 'The base database is already building.' })
  }

  const account = selected.find(name => tables.accounts.some(t => t.name === name))
  if (account) throw createError({ statusCode: 422, statusMessage: `${account} holds accounts and is never emptied.` })
  const known = new Set([...tables.groups.flatMap(g => g.tables), ...tables.other].map(t => t.name))
  const unknown = selected.find(name => !known.has(name))
  if (unknown) throw createError({ statusCode: 422, statusMessage: `${unknown} is not a table of this dump.` })

  importUpload(project, upload, selected)
  return projectDetail(requireProject(id))
})
