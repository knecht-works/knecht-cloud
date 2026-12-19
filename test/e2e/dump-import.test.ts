import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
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
  dbBase: { state: 'building' | 'ready' | 'failed', database?: string, volume?: string, error?: string } | null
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

  async function settled(what: string): Promise<ProjectRow & { dbBase: NonNullable<ProjectRow['dbBase']> }> {
    const deadline = Date.now() + IMPORT_DEADLINE_MS
    while (true) {
      const row = await project()
      if (row.dbBase && row.dbBase.state !== 'building') return { ...row, dbBase: row.dbBase }
      if (Date.now() > deadline) throw new Error(`${what} is still running after ${IMPORT_DEADLINE_MS / 60_000}min`)
      await new Promise(r => setTimeout(r, 3000))
    }
  }

  async function importDump(file: string, body: Buffer | string, database: DdevDatabase): Promise<NonNullable<ProjectRow['dbBase']>> {
    await setDatabase(database)
    await expectJson(await client.fetch(`/api/projects/${projectId}/dump?name=${file}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: typeof body === 'string' ? body : new Uint8Array(body),
    }))
    return (await settled(`The import of ${file} into ${database}`)).dbBase
  }

  const emptyTables = (tables: string[]) => client.fetch(`/api/projects/${projectId}/dump/empty`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tables }),
  })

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

  // entry_meta references entries with ON DELETE CASCADE: emptying entries must not take its rows along.
  describe.each([
    { dump: 'a mysqldump 8 dump', file: 'mysqldump-8.sql', database: 'mysql:8.4' as const, emptied: /INSERT INTO `entries`/, kept: /INSERT INTO `entry_meta` VALUES[^;]*'tags'[^;]*'draft'/ },
    { dump: 'a mariadb-dump 11 dump', file: 'mariadb-dump-11.sql', database: 'mariadb:11.4' as const, emptied: /INSERT INTO `entries`/, kept: /INSERT INTO `entry_meta` VALUES[^;]*'tags'[^;]*'draft'/ },
    { dump: 'a pg_dump 17 dump', file: 'pg-dump-17.sql', database: 'postgres:17' as const, emptied: /COPY public\.entries \([^)]*\) FROM stdin;\n(?!\\\.)/, kept: /COPY public\.entry_meta \([^)]*\) FROM stdin;\n1\ttags\t[^\n]*\n2\tdraft\t/ },
  ])('with a table to empty in $dump', ({ file, database, emptied, kept }) => {
    let row: ProjectRow

    it(`makes the export of the emptied ${database} database the dump of the project`, { timeout: 2 * IMPORT_DEADLINE_MS + 60_000 }, async () => {
      expect(await importDump(file, fixture(file), database)).toMatchObject({ state: 'ready' })
      await expectJson(await emptyTables(['entries']))
      row = await settled(`Emptying entries of ${file}`)
      expect(row.dbBase).toMatchObject({ state: 'ready', database })
      // The upload was plain SQL under this name; the export is gzipped and says so.
      expect(basename(row.dbDumpPath!)).toBe(`${file}.gz`)
    })

    // Only where this suite runs next to the instance, as in CI: the dump is not served over HTTP.
    it('leaves no row of the emptied table in it and every row of the other', (ctx) => {
      if (!row?.dbDumpPath || !existsSync(row.dbDumpPath)) return ctx.skip()
      const sql = gunzipSync(readFileSync(row.dbDumpPath)).toString()
      expect(sql).toMatch(/CREATE TABLE [`"]?(public\.)?entries/)
      expect(sql).not.toMatch(emptied)
      expect(sql).toMatch(kept)
    })
  })

  it('lists the tables of the dump and refuses to empty one that is not in it', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async () => {
    const dump = 'CREATE TABLE `entries` (`id` int NOT NULL);\nCREATE TABLE `members` (`id` int NOT NULL, `password_hash` varchar(255));\n'
    expect(await importDump('members.sql', dump, 'mysql:8.4')).toMatchObject({ state: 'ready' })
    const found = await expectJson<{ tables: { groups: { id: string, tables: { name: string }[] }[] } }>(await client.fetch(`/api/projects/${projectId}/dump/tables`))
    expect(found.tables.groups).toMatchObject([{ id: 'personal', tables: [{ name: 'members' }] }])
    const before = await project()
    const res = await emptyTables(['entries', 'ghost'])
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ statusMessage: 'ghost is not a table of this dump.' })
    expect(await project()).toMatchObject({ dbDumpPath: before.dbDumpPath, dbBase: before.dbBase })
  })

  it('empties tables chosen while the dump is still imported as it is', { timeout: 2 * IMPORT_DEADLINE_MS + 60_000 }, async () => {
    await setDatabase('mysql:8.4')
    await expectJson(await client.fetch(`/api/projects/${projectId}/dump?name=mysqldump-8.sql`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(fixture('mysqldump-8.sql')),
    }))
    expect((await project()).dbBase).toMatchObject({ state: 'building' })
    await expectJson(await emptyTables(['entries']))
    const row = await settled('Emptying entries during the import of mysqldump-8.sql')
    expect(row.dbBase).toMatchObject({ state: 'ready', database: 'mysql:8.4' })
    expect(basename(row.dbDumpPath!)).toBe('mysqldump-8.sql.gz')
  })

  it('puts the base and the dump back when emptying is cancelled', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async () => {
    expect(await importDump('mysqldump-8.sql', fixture('mysqldump-8.sql'), 'mysql:8.4')).toMatchObject({ state: 'ready' })
    const before = await project()
    await expectJson(await emptyTables(['entries']))
    await expectJson(await client.fetch(`/api/projects/${projectId}/db-base`, { method: 'DELETE' }))
    expect(await settled('The cancelled emptying')).toMatchObject({ dbDumpPath: before.dbDumpPath, dbBase: before.dbBase })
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
