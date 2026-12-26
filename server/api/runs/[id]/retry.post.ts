import { dispatchRuns } from '#server/daemon/dispatcher'
import { requireAction } from '#server/utils/session-actions'
import { withRunSessionEnv } from '#server/utils/run-view'
import { requireRun, requeueRun } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const { id } = requireAction(requireIntParam(event), 'retry')

  requeueRun(id)
  dispatchRuns()

  return withRunSessionEnv(requireRun(id))
})
