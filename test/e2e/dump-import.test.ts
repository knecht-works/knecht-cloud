import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import AdmZip from 'adm-zip'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DdevDatabase } from '#shared/utils/env-spec'
import type { E2eClient } from './client'
import { connectFixture, expectJson, importUploadedDump, login, uploadDump } from './client'

// A repo without a ddev config: only there the project setting picks the database.
const REPO = 'knecht-works/test-no-ddev'
const IMPORT_DEADLINE_MS = 8 * 60_000

interface ProjectRow {
  database: DdevDatabase | null
  dbDumpPath: string | null
  dbDumpUpload: { name: string } | null
  dbBase: { state: 'building' | 'ready' | 'failed', database?: string, volume?: string, error?: string, replaceFailed?: { error: string } } | null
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

  async function settled(what: string): Promise<ProjectRow> {
    const deadline = Date.now() + IMPORT_DEADLINE_MS
    while (true) {
      const row = await project()
      if (row.dbBase?.state !== 'building') return row
      if (Date.now() > deadline) throw new Error(`${what} is still running after ${IMPORT_DEADLINE_MS / 60_000}min`)
      await new Promise(r => setTimeout(r, 3000))
    }
  }

  async function importDump(file: string, body: Buffer, database: DdevDatabase, tables: string[] = []): Promise<ProjectRow> {
    await setDatabase(database)
    await uploadDump(client, projectId, file, new Uint8Array(body))
    await importUploadedDump(client, projectId, tables)
    return settled(`The import of ${file} into ${database}`)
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
    await client.fetch(`/api/projects/${projectId}/dump/upload`, { method: 'DELETE' })
    await client.fetch(`/api/projects/${projectId}/dump`, { method: 'DELETE' })
    await setDatabase(databaseBefore)
  })

  it.each(IMPORTS)('imports $dump into $database', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async ({ file, body, database }) => {
    const row = await importDump(file, body(), database)
    expect(row.dbBase).toMatchObject({ state: 'ready', database })
    expect(row).toMatchObject({ dbDumpPath: expect.stringMatching(new RegExp(`/${file.replaceAll('.', '\\.')}$`)), dbDumpUpload: null })
  })

  it('keeps the dump and the base in use while a new upload waits, and after it is discarded', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async () => {
    const before = await importDump('mysqldump-8.sql', fixture('mysqldump-8.sql'), 'mysql:8.4')
    const upload = await uploadDump(client, projectId, 'newer.sql', new Uint8Array(fixture('craft-backup.sql')))
    expect(upload.tables?.other.map(t => t.name).sort()).toEqual(['entries', 'entry_meta'])
    expect(await project()).toMatchObject({ dbDumpPath: before.dbDumpPath, dbBase: before.dbBase, dbDumpUpload: { name: 'newer.sql' } })
    await expectJson(await client.fetch(`/api/projects/${projectId}/dump/upload`, { method: 'DELETE' }))
    expect(await project()).toMatchObject({ dbDumpPath: before.dbDumpPath, dbBase: before.dbBase, dbDumpUpload: null })
  })

  // entry_meta references entries with ON DELETE CASCADE: emptying entries must not take its rows along.
  describe.each([
    { dump: 'a mysqldump 8 dump', file: 'mysqldump-8.sql', database: 'mysql:8.4' as const, emptied: /INSERT INTO `entries`/, kept: /INSERT INTO `entry_meta` VALUES[^;]*'tags'[^;]*'draft'/ },
    { dump: 'a gzipped mariadb-dump 11 dump', file: 'mariadb-dump-11.sql', database: 'mariadb:11.4' as const, emptied: /INSERT INTO `entries`/, kept: /INSERT INTO `entry_meta` VALUES[^;]*'tags'[^;]*'draft'/ },
    { dump: 'a pg_dump 17 dump', file: 'pg-dump-17.sql', database: 'postgres:17' as const, emptied: /COPY public\.entries \([^)]*\) FROM stdin;\n(?!\\\.)/, kept: /COPY public\.entry_meta \([^)]*\) FROM stdin;\n1\ttags\t[^\n]*\n2\tdraft\t/ },
  ])('with a table to empty in $dump', ({ file, database, emptied, kept }) => {
    let row: ProjectRow

    it(`makes the export of the emptied ${database} database the dump of the project`, { timeout: IMPORT_DEADLINE_MS + 60_000 }, async () => {
      row = await importDump(file, fixture(file), database, ['entries'])
      expect(row.dbBase).toMatchObject({ state: 'ready', database })
      expect(row.dbDumpUpload).toBeNull()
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

  it('refuses to empty a table that is not in the dump', async () => {
    await setDatabase('mysql:8.4')
    const dump = 'CREATE TABLE `entries` (`id` int NOT NULL);\nCREATE TABLE `members` (`id` int NOT NULL, `password_hash` varchar(255));\n'
    const upload = await uploadDump(client, projectId, 'members.sql', dump)
    expect(upload.tables?.groups).toMatchObject([{ id: 'personal', tables: [{ name: 'members' }] }])
    const before = await project()
    const res = await client.fetch(`/api/projects/${projectId}/dump/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tables: ['entries', 'ghost'] }),
    })
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ statusMessage: 'ghost is not a table of this dump.' })
    expect(await project()).toMatchObject({ dbDumpPath: before.dbDumpPath, dbBase: before.dbBase, dbDumpUpload: { name: 'members.sql' } })
  })

  it('puts the base and the dump back when the import is cancelled, and keeps the upload', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async () => {
    const before = await importDump('mysqldump-8.sql', fixture('mysqldump-8.sql'), 'mysql:8.4')
    await uploadDump(client, projectId, 'cancelled.sql', new Uint8Array(fixture('craft-backup.sql')))
    await importUploadedDump(client, projectId, ['entries'])
    await expectJson(await client.fetch(`/api/projects/${projectId}/db-base`, { method: 'DELETE' }))
    expect(await settled('The cancelled import')).toMatchObject({ dbDumpPath: before.dbDumpPath, dbBase: before.dbBase, dbDumpUpload: { name: 'cancelled.sql' } })
  })

  // ddev strips the sandbox line only from a dump it reads with --file, and Knecht streams the dump in:
  // a client from before the sandbox mode stops at it. A ddev release that strips the line from stdin too
  // fails this test, and then the import has to end 'ready'.
  it('fails on a mariadb-dump 11 dump for MariaDB 10.4 with the database\'s own error, and keeps the dump, the base and the upload', { timeout: IMPORT_DEADLINE_MS + 60_000 }, async () => {
    const before = await project()
    const row = await importDump('mariadb-dump-11.sql', fixture('mariadb-dump-11.sql'), 'mariadb:10.4')
    expect(row.dbBase).toEqual({ ...before.dbBase, replaceFailed: { error: 'ERROR at line 1: Unknown command \'\\-\'.' } })
    expect(row).toMatchObject({ dbDumpPath: before.dbDumpPath, dbDumpUpload: { name: 'mariadb-dump-11.sql' } })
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
