import { defineEventHandler, readBody } from 'h3'
import { createKnecht } from '#server/stores/knechte'
import { parseNewKnecht } from '#server/utils/knechte'

export default defineEventHandler(async (event) => {
  return createKnecht(parseNewKnecht(await readBody(event)))
})
