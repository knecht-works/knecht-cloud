import { dispatchRuns } from '#server/daemon/dispatcher'
import { requireRunAction } from '#server/utils/session-actions'
import { requireRun, retryEndedRun } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const { id } = requireRunAction(requireIntParam(event), 'retry')

  retryEndedRun(id)
  dispatchRuns()

  return requireRun(id)
})
