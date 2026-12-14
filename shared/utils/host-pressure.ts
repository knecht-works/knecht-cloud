export type PressureLevel = 'ok' | 'tight' | 'full'

export interface ResourceUsage {
  usedBytes: number
  totalBytes: number
  level: PressureLevel
}

export interface HostPressure {
  memory: ResourceUsage | null
  disk: ResourceUsage | null
}

export const PRESSURE_THRESHOLDS = { tight: 80, full: 95 } as const
// A level drops only this far below its threshold, so a reading around it does not make the banner flicker.
const HYSTERESIS = 5

const RANK: Record<PressureLevel, number> = { ok: 0, tight: 1, full: 2 }

export function pressureLevel(usedPercent: number, previous: PressureLevel = 'ok'): PressureLevel {
  const reaches = (level: Exclude<PressureLevel, 'ok'>) => {
    const threshold = PRESSURE_THRESHOLDS[level]
    return usedPercent >= threshold || (RANK[previous] >= RANK[level] && usedPercent >= threshold - HYSTERESIS)
  }
  if (reaches('full')) return 'full'
  if (reaches('tight')) return 'tight'
  return 'ok'
}
