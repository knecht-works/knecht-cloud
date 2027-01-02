import { defineEventHandler } from 'h3'
import { projectMemory } from '#server/stores/notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  projectMemory.remove(projectMemory.require(requireIntParam(event), requireIntParam(event, 'noteId')))
  return { ok: true }
})
