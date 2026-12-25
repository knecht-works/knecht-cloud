import { readFile } from 'node:fs/promises'
import { availableParallelism, release } from 'node:os'
import { execa } from 'execa'
import { currentVersion, newerReleases, type Release } from '#server/utils/version'
import { getSettings } from '#server/utils/settings'

export type ContainerStatus = 'running' | 'healthy' | 'starting' | 'unhealthy' | 'restarting' | 'paused'

export interface HostContainer {
  name: string
  status: ContainerStatus
}

export interface SystemInfo {
  dockerVersion: string
  ddevVersion: string | null
  hostContainers: HostContainer[]
  version: { current: string, latest: string | null, updateAvailable: boolean, newReleases: Release[] }
  host: { cpus: number, kernel: string, swapBytes: number | null, startedAt: string }
}

const startedAt = new Date(Date.now() - process.uptime() * 1000).toISOString()

async function swapBytes(): Promise<number | null> {
  const match = /^SwapTotal:\s+(\d+) kB$/m.exec(await readFile('/proc/meminfo', 'utf8').catch(() => ''))
  return match ? Number(match[1]) * 1024 : null
}

// Expects `docker ps --format '{{.Names}}\t{{.State}}\t{{.Status}}'`; health only shows up in the status text.
export function parseHostContainers(stdout: string): HostContainer[] {
  return stdout.split('\n').filter(line => line.trim()).map((line) => {
    const [name = '', state = '', text = ''] = line.split('\t').map(s => s.trim())
    const status: ContainerStatus = state === 'restarting' || state === 'paused'
      ? state
      : text.includes('(unhealthy)')
        ? 'unhealthy'
        : text.includes('(health: starting)')
          ? 'starting'
          : text.includes('(healthy)') ? 'healthy' : 'running'
    return { name, status }
  })
}

export async function getSystemInfo(): Promise<SystemInfo> {
  const [dockerVersion, ddevVersion, hostContainers, newReleases, swap] = await Promise.all([
    execa('docker', ['version', '--format', '{{.Server.Version}}'])
      .then(r => r.stdout.trim() || 'unknown')
      .catch(() => 'not available'),
    execa('ddev', ['--version'])
      .then(r => r.stdout.replace(/^ddev version\s*/i, '').trim() || 'unknown')
      .catch(() => null),
    execa('docker', ['ps', '--format', '{{.Names}}\t{{.State}}\t{{.Status}}'])
      .then(r => parseHostContainers(String(r.stdout)))
      .catch(() => []),
    newerReleases(getSettings().prereleaseUpdates),
    swapBytes(),
  ])

  const latest = newReleases[0]?.tag ?? null
  const version = {
    current: currentVersion(),
    latest,
    updateAvailable: latest !== null,
    newReleases,
  }

  const host = { cpus: availableParallelism(), kernel: release(), swapBytes: swap, startedAt }
  return { dockerVersion, ddevVersion, hostContainers, version, host }
}
