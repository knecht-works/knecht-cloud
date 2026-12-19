import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import AdmZip from 'adm-zip'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DdevDatabase } from '#shared/utils/env-spec'
import type { E2eClient } from './client'
import { connectFixture, expectJson, login } from './client'

// A repo without a ddev config: only there the project setting picks the database.
const REPO = 'knecht-works/test-no-ddev'
const IMPORT_DEADLINE_MS = 8 * 60_000

interface ProjectRow {
  database: DdevDatabase | null
  dbDumpPath: string | null
  dbBase: { state: 'building' | 'ready' | 'failed', database?: string, error?: string } | null
}

// Made by the tools they are named after, from the same three rows; see test/fixtures/dumps/README.md.
const fixture = (name: string) => readFileSync(join(import.meta.dirname, '../fixtures/dumps', name))

function zippedOnMac(sql: Buffer): Buffer {
  const zip = new AdmZip()
  zip.addFile('__MACOSX/._dump.sql', Buffer.from('\x00\x05\x16\x07\x00\x02\x00\x00Mac OS X        ', 'latin1'))
  zip.addFile('dump.sql', sql)
  return zip.toBuffer()
}

const IMPORTS: { dump: string, file: string, body: () => Buffer, database: DdevDatabase }[] = [
  { dump: 'a mysqldump 8 dump', file: 'mysqldump-8.sql', body: () => fixture('mysqldump-8.sql'), database: 'mysql:8.4' },
  { dump: 'a Craft backup made with --no-autocommit', file: 'craft-backup.sql', body: () => fixture('craft-backup.sql'), database: 'mysql:8.4' },
  { dump: 'a gzipped mariadb-dump 11 dump with the sandbox line', file: 'mariadb-dump-11.sql.gz', body: () => gzipSync(fixture('mariadb-dump-11.sql')), database: 'mariadb:11.4' },
  { dump: 'a dump zipped on macOS', file: 'dump.zip', body: () => zippedOnMac(fixture('mariadb-dump-11.sql')), database: 'mariadb:11.4' },
  { dump: 'a plain pg_dump 17 dump', file: 'pg-dump-17.sql', body: () => fixture('pg-dump-17.sql'), database: 'postgres:17' },
]

describe('import of a database dump', () => {
  let client: E2eClient
  let projectId: number
  let ownProject = false
  let databaseBefore: DdevDatabase | null = null

  const project = async () => expectJson<ProjectRow>(await client.fetch(`/api/projects/${projectId}`))

  async function setDatabase(database: DdevDatabase | null): Promise<void> {
    await expectJson(await client.fetch(`/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ database }),
    }))
  }

  async function importDump(file: string, body: Buffer, database: DdevDatabase): Promise<NonNullable<ProjectRow['dbBase']>> {
    await setDatabase(database)
    await expectJson(await client.fetch(`/api/projects/${projectId}/dump?name=${file}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(body),
    }))
    const deadline = Date.now() + IMPORT_DEADLINE_MS
    while (true) {
      const base = (await project()).dbBase
      if (base && base.state !== 'building') return base
      if (Date.now() > deadline) throw new Error(`The import of ${file} into ${database} is still running after ${IMPORT_DEADLINE_MS / 60_000}min`)
      await new Promise(r => setTimeout(r, 3000))
    }
  }

  beforeAll(async () => {
    client = await login()
    const connected = await connectFixture(client, REPO)
    projectId = connected.projectId
    ownProject = connected.own
    const before = await project()
    if (before.dbDumpPath) throw new Error(`${REPO} is connected on this instance and has a dump, which this test would replace. Remove the dump or the project first.`)
    databaseBefore = before.database
  })

  afterAll(async () => {
    if (!projectId) return
    if (ownProject) {
      await client.fetch(`/api/projects/${projectId}`, { method: 'DELETE' })
      return
    }
    await client.fetch(`/api/projects/${projectId}/dump`, { method: 'DELETE' })
    await setDatabase(databaseBefore)
  })

  it.each(IMPORTS)('imports $dump into $database', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async ({ file, body, database }) => {
    expect(await importDump(file, body(), database)).toMatchObject({ state: 'ready', database })
  })

  // ddev strips the sandbox line only from a dump it reads with --file, and Knecht streams the dump in:
  // a client from before the sandbox mode stops at it. A ddev release that strips the line from stdin too
  // fails this test, and then the import has to end 'ready'.
  it('fails on a mariadb-dump 11 dump for MariaDB 10.4 with the database\'s own error', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async () => {
    const base = await importDump('mariadb-dump-11.sql', fixture('mariadb-dump-11.sql'), 'mariadb:10.4')
    expect(base).toEqual({ state: 'failed', error: 'ERROR at line 1: Unknown command \'\\-\'.' })
  })

  it('refuses a dump of the other database type on upload', async () => {
    await setDatabase('postgres:17')
    const res = await client.fetch(`/api/projects/${projectId}/dump?name=mysqldump-8.sql`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(fixture('mysqldump-8.sql')),
    })
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ statusMessage: 'A MySQL or MariaDB dump, but the project uses PostgreSQL.' })
  })
})
