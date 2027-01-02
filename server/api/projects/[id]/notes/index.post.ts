import { defineEventHandler, readBody } from 'h3'
import { projectMemory } from '#server/stores/notes'
import { requireProject } from '#server/stores/projects'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const { id } = requireProject(requireIntParam(event))
  return projectMemory.create(id, body)
})
