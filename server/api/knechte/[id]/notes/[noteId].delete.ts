import { defineEventHandler } from 'h3'
import { deleteKnechtNote, requireKnechtNote } from '#server/stores/knecht-notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  deleteKnechtNote(requireKnechtNote(requireIntParam(event), requireIntParam(event, 'noteId')))
  return { ok: true }
})
