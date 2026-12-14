import { runningPreviewCount } from '#server/daemon/envs'
import { runCounts } from '#server/daemon/dispatcher'
import { capacityLimits } from '#server/utils/settings'
import { defineEventHandler } from 'h3'

export default defineEventHandler(() => {
  const { maxConcurrentRuns, maxRunningPreviews } = capacityLimits()
  return {
    previews: { running: runningPreviewCount(), limit: maxRunningPreviews },
    runs: { ...runCounts(), limit: maxConcurrentRuns },
  }
})
