import { defineEventHandler } from 'h3'
import { deleteKnecht, requireKnecht } from '#server/stores/knechte'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  deleteKnecht(requireKnecht(requireIntParam(event)).id)
  return { ok: true }
})
