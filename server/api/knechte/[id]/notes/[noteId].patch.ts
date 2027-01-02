import { defineEventHandler, readBody } from 'h3'
import { requireKnechtNote, updateKnechtNote, WRITTEN_BY_HAND } from '#server/stores/knecht-notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const note = requireKnechtNote(requireIntParam(event), requireIntParam(event, 'noteId'))
  updateKnechtNote(note, body, WRITTEN_BY_HAND)
  return { ok: true }
})
