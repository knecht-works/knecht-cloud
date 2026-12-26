import { getRunView } from '#server/stores/runs'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const run = getRunView(requireIntParam(event))
  if (!run) throw createError({ statusCode: 404, statusMessage: 'Run not found' })
  return run
})
