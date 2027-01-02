import { defineEventHandler, readBody } from 'h3'
import { requireKnecht } from '#server/stores/knechte'
import { knechtMemory } from '#server/stores/notes'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const { id } = requireKnecht(requireIntParam(event))
  return knechtMemory.create(id, body)
})
