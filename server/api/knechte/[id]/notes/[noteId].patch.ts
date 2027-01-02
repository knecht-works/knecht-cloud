import { defineEventHandler, readBody } from 'h3'
import { requireKnechtNote, updateKnechtNote } from '#server/stores/knecht-notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const note = requireKnechtNote(requireIntParam(event), requireIntParam(event, 'noteId'))
  updateKnechtNote(note, body)
  return { ok: true }
})
