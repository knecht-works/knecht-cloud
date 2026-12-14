import { totalmem } from 'node:os'
import { SETTINGS_LIMITS } from '#shared/utils/settings-limits'

export interface Capacity {
  maxConcurrentRuns: number
  maxRunningPreviews: number
}

// Kept for the system, Docker, Knecht and Caddy.
const HOST_RESERVE_MB = 2048
// Every preview counts the same, whatever its project needs. Idle previews measured 170 to 700 MB; swap absorbs the heavy ones.
const PREVIEW_MB = 512
const RUN_MB = 1536
// Runs also load the CPU, so they grow slower with memory than previews do.
const HOST_MB_PER_RUN = 4096

export function hostMemoryMb(): number {
  return Math.floor(totalmem() / 1024 ** 2)
}

// A run works inside a preview, so it costs both; what is left after the runs goes to idle previews.
// Runs set by hand trade against previews: fewer runs leave room for more, and every run still gets one.
export function autoCapacity(hostMb: number, runs?: number): Capacity {
  const usable = hostMb - HOST_RESERVE_MB
  const maxConcurrentRuns = runs ?? clamp(Math.round(hostMb / HOST_MB_PER_RUN), SETTINGS_LIMITS.maxConcurrentRuns)
  const fit = Math.floor((usable - maxConcurrentRuns * RUN_MB) / PREVIEW_MB)
  const maxRunningPreviews = clamp(Math.max(maxConcurrentRuns, fit), SETTINGS_LIMITS.maxRunningPreviews)
  return { maxConcurrentRuns, maxRunningPreviews }
}

function clamp(value: number, { min, max }: { min: number, max: number }): number {
  return Math.min(max, Math.max(min, value))
}
