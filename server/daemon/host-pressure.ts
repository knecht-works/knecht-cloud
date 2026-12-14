import { readFile, statfs } from 'node:fs/promises'
import { dataDir } from '#server/utils/storage'
import { emitTopics } from '#server/utils/live'
import { liveTopics } from '#shared/utils/live-topics'
import { pressureLevel, type HostPressure, type PressureLevel, type ResourceUsage } from '#shared/utils/host-pressure'

let current: HostPressure | null = null

export async function hostPressure(): Promise<HostPressure> {
  return current ?? await refreshHostPressure()
}

export async function refreshHostPressure(): Promise<HostPressure> {
  const [memory, disk] = await Promise.all([memoryBytes(), diskBytes()])
  const next: HostPressure = {
    memory: usage(memory, current?.memory?.level),
    disk: usage(disk, current?.disk?.level),
  }
  const changed = next.memory?.level !== current?.memory?.level || next.disk?.level !== current?.disk?.level
  const pressing = next.memory?.level !== 'ok' || next.disk?.level !== 'ok'
  current = next
  // While a banner shows, its numbers follow the host.
  if (changed || pressing) emitTopics(liveTopics.hostPressure)
  return next
}

function usage(bytes: { used: number, total: number } | null, previous: PressureLevel | undefined): ResourceUsage | null {
  if (!bytes || bytes.total <= 0) return null
  return { usedBytes: bytes.used, totalBytes: bytes.total, level: pressureLevel((bytes.used / bytes.total) * 100, previous) }
}

// /proc/meminfo inside the container reports the host's memory.
async function memoryBytes(): Promise<{ used: number, total: number } | null> {
  try {
    const info = await readFile('/proc/meminfo', 'utf8')
    const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(info)?.[1] ?? Number.NaN) * 1024
    const total = kb('MemTotal')
    const available = kb('MemAvailable')
    return Number.isFinite(total) && Number.isFinite(available) ? { used: total - available, total } : null
  }
  catch {
    return null
  }
}

async function diskBytes(): Promise<{ used: number, total: number } | null> {
  try {
    const { blocks, bavail, bsize } = await statfs(dataDir())
    return { used: (blocks - bavail) * bsize, total: blocks * bsize }
  }
  catch {
    return null
  }
}
