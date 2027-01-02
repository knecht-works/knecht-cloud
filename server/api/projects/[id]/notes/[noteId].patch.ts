import { defineEventHandler, readBody } from 'h3'
import { projectMemory, WRITTEN_BY_HAND } from '#server/stores/notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const note = projectMemory.require(requireIntParam(event), requireIntParam(event, 'noteId'))
  projectMemory.update(note, body, WRITTEN_BY_HAND)
  return { ok: true }
})
