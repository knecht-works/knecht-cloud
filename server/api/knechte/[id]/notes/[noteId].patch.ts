import { defineEventHandler, readBody } from 'h3'
import { knechtMemory, WRITTEN_BY_HAND } from '#server/stores/notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const note = knechtMemory.require(requireIntParam(event), requireIntParam(event, 'noteId'))
  knechtMemory.update(note, body, WRITTEN_BY_HAND)
  return { ok: true }
})
