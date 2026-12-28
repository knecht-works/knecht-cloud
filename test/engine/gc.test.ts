import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runLogsDir } from '#server/utils/run-logs'

const { reapOrphanRunLogs, staleBuilders, staleDumpFiles, staleImages, stalePackageCaches, staleReleaseImages, staleSessionVolumes } = await import('#server/daemon/gc')

const keep = { ddevTag: 'v1.25.5', sharedWebTag: 'v1.25.5-new', sessions: new Set([216]), building: (tag: string) => tag.includes('knecht-base-31-live') }

describe('staleImages', () => {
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

  it('keeps the shared web image without any session on it, and drops its old versions and the images of deleted sessions', () => {
    expect(staleImages([
      'knecht-web:v1.25.5-new',
      'knecht-web:v1.25.5-new-knecht-run-216-built',
      'knecht-web:v1.25.5-new-knecht-run-9-built',
      'knecht-web:v1.25.5-old',
      'knecht-web:v1.25.5-old-knecht-run-216-built',
      'knecht-web:v1.25.2-new',
    ], keep)).toEqual([
      'knecht-web:v1.25.5-new-knecht-run-9-built',
      'knecht-web:v1.25.5-old',
      'knecht-web:v1.25.5-old-knecht-run-216-built',
      'knecht-web:v1.25.2-new',
    ])
  })

  it('drops the postgres images built for deleted sessions and finished database builds, never postgres itself', () => {
    expect(staleImages([
      'postgres:17',
      'postgres:17-knecht-run-216-built',
      'postgres:17-knecht-run-9-built',
      'postgres:17-knecht-base-3-old-built',
      'postgres:17-knecht-base-31-live-built',
      'postgres:17-other-project-built',
    ], keep)).toEqual([
      'postgres:17-knecht-run-9-built',
      'postgres:17-knecht-base-3-old-built',
    ])
  })

  it('drops the images that the services of deleted sessions were built as, and no others', () => {
    expect(staleImages([
      'acme/search:1-knecht-run-9-search-built',
      'acme/search:1-knecht-run-216-search-built',
      'ddev/session:acme-search-1-knecht-run-216-built',
      'acme/search:1',
    ], keep)).toEqual(['acme/search:1-knecht-run-9-search-built'])
  })

  it('leaves the shared web images alone while the current one is unknown', () => {
    expect(staleImages(['knecht-web:v1.25.2-old'], { ...keep, sharedWebTag: null })).toEqual([])
  })
})

describe('stalePackageCaches', () => {
  it('drops the package caches of deleted projects', () => {
    expect(stalePackageCaches(['knecht-package-cache-3', 'knecht-package-cache-31'], new Set([31]))).toEqual(['knecht-package-cache-3'])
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
