import { totalmem } from 'node:os'
import { SETTINGS_LIMITS } from '#shared/utils/settings-limits'

export interface Capacity {
  maxConcurrentRuns: number
  maxRunningPreviews: number
}

// Kept for the system, Docker, Knecht and Caddy.
const HOST_RESERVE_MB = 2048
// Deliberately round and on the high side: every preview counts the same, whatever its project needs.
const PREVIEW_MB = 1024
const RUN_MB = 1536

export function hostMemoryMb(): number {
  return Math.floor(totalmem() / 1024 ** 2)
}

// A run works inside a preview, so it costs both; what is left after the runs goes to idle previews.
export function autoCapacity(hostMb: number): Capacity {
  const usable = hostMb - HOST_RESERVE_MB
  const maxConcurrentRuns = clamp(Math.floor(usable / (PREVIEW_MB + RUN_MB)), SETTINGS_LIMITS.maxConcurrentRuns)
  const maxRunningPreviews = clamp(Math.floor((usable - maxConcurrentRuns * RUN_MB) / PREVIEW_MB), SETTINGS_LIMITS.maxRunningPreviews)
  return { maxConcurrentRuns, maxRunningPreviews }
}

function clamp(value: number, { min, max }: { min: number, max: number }): number {
  return Math.min(max, Math.max(min, value))
}
