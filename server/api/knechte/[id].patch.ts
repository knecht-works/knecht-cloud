import { defineEventHandler, readBody } from 'h3'
import { requireKnecht, updateKnecht } from '#server/stores/knechte'
import { requireIntParam } from '#server/utils/http'
import { parseKnechtPatch } from '#server/utils/knechte'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const { id } = requireKnecht(requireIntParam(event))
  return updateKnecht(id, parseKnechtPatch(body, id))
})
