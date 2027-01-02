import { defineEventHandler, readBody } from 'h3'
import { createKnechtNote } from '#server/stores/knecht-notes'
import { requireKnecht } from '#server/stores/knechte'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const { id } = requireKnecht(requireIntParam(event))
  return createKnechtNote(id, body)
})
