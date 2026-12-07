import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runLogsDir } from '#server/utils/run-logs'

const { reapOrphanRunLogs, staleBuilders, staleDumpFiles, staleImages, staleReleaseImages, staleSessionVolumes } = await import('#server/daemon/gc')

const keep = { ddevTag: 'v1.25.5', sessions: new Set([216]), building: (tag: string) => tag.includes('knecht-base-31-live') }

describe('staleImages', () => {
  it('drops the images of sessions without a stack and keeps the live ones', () => {
    expect(staleImages([
      'ddev/ddev-webserver:v1.25.5-knecht-run-216-built',
      'ddev/ddev-webserver:v1.25.5-knecht-run-214-built',
      'ddev/ddev-dbserver-mysql-8.0:v1.25.5-knecht-run-214-built',
    ], keep)).toEqual([
      'ddev/ddev-webserver:v1.25.5-knecht-run-214-built',
      'ddev/ddev-dbserver-mysql-8.0:v1.25.5-knecht-run-214-built',
    ])
  })

  it('drops a finished base builder and keeps a running one', () => {
    expect(staleImages([
      'ddev/ddev-webserver:v1.25.5-knecht-base-31-done-built',
      'ddev/ddev-webserver:v1.25.5-knecht-base-31-live-built',
    ], keep)).toEqual(['ddev/ddev-webserver:v1.25.5-knecht-base-31-done-built'])
  })

  it('drops the image set of another ddev version, the workspace image included', () => {
    expect(staleImages([
      'ddev/ddev-webserver:v1.25.2',
      'ddev/ddev-webserver:v1.25.2-cfx-probe-built',
      'knecht-workspace:v1.25.2-1000-1000',
      'ddev/ddev-webserver:v1.25.5',
      'ddev/ddev-webserver:v1.25.5-knecht-warmup-built',
      'knecht-workspace:v1.25.5-1000-1000',
      'ddev/ddev-webserver:v1.25.50',
    ], keep)).toEqual([
      'ddev/ddev-webserver:v1.25.2',
      'ddev/ddev-webserver:v1.25.2-cfx-probe-built',
      'knecht-workspace:v1.25.2-1000-1000',
      'ddev/ddev-webserver:v1.25.50',
    ])
  })

  it('leaves foreign and unversioned images alone, and every version when the current one is unknown', () => {
    expect(staleImages(['mariadb:10.6', 'ddev/ddev-utilities:latest', 'knecht-sandbox:latest'], keep)).toEqual([])
    expect(staleImages(['ddev/ddev-webserver:v1.25.2'], { ...keep, ddevTag: null })).toEqual([])
  })

  it('drops a live session\'s image built by another ddev version', () => {
    expect(staleImages([
      'ddev/ddev-webserver:v1.25.4-knecht-run-216-built',
      'ddev/ddev-webserver:v1.25.5-knecht-run-216-built',
    ], keep)).toEqual(['ddev/ddev-webserver:v1.25.4-knecht-run-216-built'])
  })
})

describe('staleReleaseImages', () => {
  it('drops the releases older than the running one', () => {
    expect(staleReleaseImages([
      'ghcr.io/knecht-works/knecht-cloud:v0.20.1',
      'ghcr.io/knecht-works/knecht-cloud:v0.21.0',
      'ghcr.io/knecht-works/knecht-cloud:v0.22.0',
      'ghcr.io/knecht-works/knecht-cloud:latest',
      'caddy:2-alpine',
    ], 'v0.21.0')).toEqual(['ghcr.io/knecht-works/knecht-cloud:v0.20.1'])
  })

  it('drops pre-releases older than the running version', () => {
    expect(staleReleaseImages([
      'ghcr.io/knecht-works/knecht-cloud:v0.21.0-rc.1',
      'ghcr.io/knecht-works/knecht-cloud:v0.21.0',
      'ghcr.io/knecht-works/knecht-cloud:v0.22.0-rc.1',
    ], 'v0.21.0')).toEqual(['ghcr.io/knecht-works/knecht-cloud:v0.21.0-rc.1'])
    expect(staleReleaseImages([
      'ghcr.io/knecht-works/knecht-cloud:v0.21.0',
      'ghcr.io/knecht-works/knecht-cloud:v0.22.0-rc.1',
      'ghcr.io/knecht-works/knecht-cloud:v0.22.0-rc.2',
      'ghcr.io/knecht-works/knecht-cloud:v0.22.0-rc.3',
    ], 'v0.22.0-rc.2')).toEqual([
      'ghcr.io/knecht-works/knecht-cloud:v0.21.0',
      'ghcr.io/knecht-works/knecht-cloud:v0.22.0-rc.1',
    ])
  })

  it('keeps every release when the running version is no release', () => {
    expect(staleReleaseImages(['ghcr.io/knecht-works/knecht-cloud:v0.20.1'], 'dev')).toEqual([])
  })
})

describe('staleSessionVolumes', () => {
  it('drops the volumes of sessions without a stack and keeps the others', () => {
    expect(staleSessionVolumes([
      'knecht-run-216-mariadb\tddev-knecht-run-216',
      'knecht-run-214-mariadb\tddev-knecht-run-214',
      'ddev-knecht-run-214-web-cache\tddev-knecht-run-214',
      'knecht-base-3-abc-mariadb\tddev-knecht-base-3-abc',
      'knecht-cloud_nuxt\tknecht-cloud',
      'ddev-global-cache\t',
    ], id => id === 216)).toEqual(['knecht-run-214-mariadb', 'ddev-knecht-run-214-web-cache'])
  })
})

describe('staleBuilders', () => {
  it('names each builder left behind once and keeps the running one', () => {
    expect(staleBuilders([
      'ddev-knecht-base-3-old-web',
      'ddev-knecht-base-3-old-db',
      'ddev-knecht-base-32-live-db',
      'ddev-knecht-run-216-web',
    ], name => name === 'knecht-base-32-live')).toEqual(['knecht-base-3-old'])
  })
})

describe('staleDumpFiles', () => {
  const now = Date.UTC(2026, 11, 1, 12)
  const minutesAgo = (m: number) => now - m * 60_000

  it('keeps the current dump and recently written files, and names the rest', () => {
    expect(staleDumpFiles([
      { name: 'current.sql', mtimeMs: minutesAgo(600) },
      { name: 'old.sql', mtimeMs: minutesAgo(120) },
      { name: 'just-uploaded.sql', mtimeMs: minutesAgo(1) },
      { name: 'uploading.sql.part', mtimeMs: minutesAgo(5) },
      { name: 'abandoned.sql.part', mtimeMs: minutesAgo(120) },
    ], 'current.sql', now)).toEqual(['old.sql', 'abandoned.sql.part'])
  })
})

describe('reapOrphanRunLogs', () => {
  it('removes orphan plain, archived and stale partial log files while keeping live and fresh ones', () => {
    const dir = runLogsDir()
    mkdirSync(dir, { recursive: true })
    const now = Date.now()
    const write = (name: string, ageMs = 0) => {
      const p = join(dir, name)
      writeFileSync(p, 'x')
      if (ageMs) {
        const t = (now - ageMs) / 1000
        utimesSync(p, t, t)
      }
      return p
    }

    const livePlain = write('10.log')
    const liveGz = write('11.log.gz')
    const orphanPlain = write('12.log')
    const orphanGz = write('13.log.gz')
    const freshPartial = write('14.log.gz.abc.partial', 60_000)
    const stalePartial = write('15.log.gz.def.partial', 2 * 60 * 60_000)

    const removed = reapOrphanRunLogs(new Set([10, 11]), now)
    expect(removed).toEqual(expect.arrayContaining(['12.log', '13.log.gz', '15.log.gz.def.partial']))
    expect(removed).toHaveLength(3)
    expect(existsSync(livePlain)).toBe(true)
    expect(existsSync(liveGz)).toBe(true)
    expect(existsSync(freshPartial)).toBe(true)
    expect(existsSync(orphanPlain)).toBe(false)
    expect(existsSync(orphanGz)).toBe(false)
    expect(existsSync(stalePartial)).toBe(false)
  })
})
