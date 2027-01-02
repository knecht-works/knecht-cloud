import { defineEventHandler } from 'h3'
import { knechtMemory } from '#server/stores/notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  knechtMemory.remove(knechtMemory.require(requireIntParam(event), requireIntParam(event, 'noteId')))
  return { ok: true }
})
