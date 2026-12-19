import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventHandler } from 'h3'
import { callRoute } from '../helpers/routes'
import { makeProject } from '../helpers/db'

let freeBytes = Number.MAX_SAFE_INTEGER
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, statfs: async (path: string) => ({ ...await fs.statfs(path), bavail: Math.floor(freeBytes / 4096), bsize: 4096 }) }
})
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
const importUpload = vi.fn()
vi.mock('#server/daemon/db-base', async original => ({ ...await original<typeof import('#server/daemon/db-base')>(), importUpload }))

const { requireProject, setProjectDbBase, updateProjectConfig } = await import('#server/stores/projects')
const { projectDumpDir, projectSharedDir } = await import('#server/utils/storage')
const dumpHandler = (await import('#server/api/projects/[id]/dump.post')).default
const tablesGetHandler = (await import('#server/api/projects/[id]/dump/tables.get')).default
const uploadGetHandler = (await import('#server/api/projects/[id]/dump/upload.get')).default
const uploadDeleteHandler = (await import('#server/api/projects/[id]/dump/upload.delete')).default
const importHandler = (await import('#server/api/projects/[id]/dump/import.post')).default
const sharedHandler = (await import('#server/api/projects/[id]/shared.post')).default

beforeEach(() => {
  importUpload.mockReset()
})

function upload(handler: EventHandler, path: string, body: string | Uint8Array | ReadableStream, headers: Record<string, string> = {}) {
  return callRoute(handler, { route: '/projects/:id/x', path, body, headers: { 'content-type': 'application/octet-stream', ...headers } })
}

const waitingDir = (projectId: number) => join(projectDumpDir(projectId), 'waiting')
const waitingFiles = (projectId: number) => readdirSync(waitingDir(projectId)).filter(name => name !== '.tables.json')

function chunk(handler: EventHandler, path: string, body: string, offset: number, total: number) {
  return upload(handler, path, body, { 'x-upload-offset': String(offset), 'x-upload-total': String(total) })
}

describe('chunked uploads', () => {
  it('assembles the chunks and finishes only with the last one', async () => {
    const project = makeProject()
    const path = `/projects/${project.id}/x?name=parts.sql`
    expect((await chunk(dumpHandler, path, 'CREATE ', 0, 15)).status).toBe(204)
    expect(requireProject(project.id).dbDumpPath).toBeNull()
    expect((await chunk(dumpHandler, path, 'TABLE t', 7, 15)).status).toBe(204)
    expect(existsSync(waitingDir(project.id))).toBe(false)
    expect((await chunk(dumpHandler, path, ';', 14, 15)).status).toBe(200)
    expect(readFileSync(join(waitingDir(project.id), 'parts.sql'), 'utf8')).toBe('CREATE TABLE t;')
    expect(readdirSync(projectDumpDir(project.id))).toEqual(['waiting'])
  })

  it('accepts a chunk again after a failed attempt left part of it behind', async () => {
    const project = makeProject()
    const path = `/projects/${project.id}/x?name=retry.sql`
    await chunk(dumpHandler, path, 'CREATE ', 0, 15)
    await chunk(dumpHandler, path, 'TAB', 7, 15)
    expect((await chunk(dumpHandler, path, 'TABLE t', 7, 15)).status).toBe(204)
    expect((await chunk(dumpHandler, path, ';', 14, 15)).status).toBe(200)
    expect(readFileSync(join(waitingDir(project.id), 'retry.sql'), 'utf8')).toBe('CREATE TABLE t;')
  })

  it('refuses a chunk that would leave a gap', async () => {
    const project = makeProject()
    const path = `/projects/${project.id}/x?name=gap.sql`
    await chunk(dumpHandler, path, 'CREATE ', 0, 15)
    expect((await chunk(dumpHandler, path, ';', 14, 15)).status).toBe(409)
  })

  it('refuses a chunk that reaches past the declared total', async () => {
    const project = makeProject()
    expect((await chunk(dumpHandler, `/projects/${project.id}/x?name=over.sql`, 'CREATE TABLE', 0, 5)).status).toBe(400)
  })
})

describe('POST /api/projects/:id/dump', () => {
  it('refuses a chunked body that announces no size', async () => {
    const project = makeProject()
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('CREATE TABLE t (id int);'))
        controller.close()
      },
    })
    const res = await upload(dumpHandler, `/projects/${project.id}/x?name=chunked.sql`, body)
    expect(res.status).toBe(411)
    expect(requireProject(project.id).dbDumpPath).toBeNull()
  })

  it('refuses a dump larger than the free disk space before writing anything', async () => {
    const project = makeProject()
    freeBytes = 10
    try {
      const res = await upload(dumpHandler, `/projects/${project.id}/x?name=big.sql`, 'x'.repeat(100))
      expect(res.status).toBe(507)
      expect(requireProject(project.id).dbDumpPath).toBeNull()
    }
    finally {
      freeBytes = Number.MAX_SAFE_INTEGER
    }
  })
})

describe('the check of an uploaded dump', () => {
  const MYSQL_DUMP = '-- MySQL dump 10.13  Distrib 8.0.40, for Linux (x86_64)\n--\n/*!40101 SET NAMES utf8mb4 */;\nCREATE TABLE t (id int);\n'
  const PG_DUMP = '--\n-- PostgreSQL database dump\n--\n\nSET statement_timeout = 0;\nCREATE TABLE t (id integer);\n'
  const NOT_SQL = 'Not a plain SQL dump. Use .sql, .sql.gz or .zip.'
  const zipOf = (files: Record<string, string>) => {
    const zip = new AdmZip()
    for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content))
    return zip.toBuffer()
  }
  const postgresProject = () => makeProject({ ddevEnv: { webserver: null, phpVersion: null, dbType: 'postgres', dbVersion: '17', nodeVersion: null, packageManager: null } })

  it.each([
    ['plain SQL', 'dump.sql', MYSQL_DUMP],
    ['gzipped SQL under a name that hides it', 'dump.sql', gzipSync(MYSQL_DUMP)],
    ['a zip that holds a .sql file next to macOS metadata', 'dump.zip', zipOf({ '__MACOSX/._dump.sql': 'Mac OS X', 'dump.sql': MYSQL_DUMP })],
    ['SQL that starts with a UTF-8 byte order mark', 'dump.sql', `\uFEFF${MYSQL_DUMP}`],
  ])('accepts %s', async (_name, file, body) => {
    const project = makeProject()
    const res = await upload(dumpHandler, `/projects/${project.id}/x?name=${file}`, body)
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ dbDumpPath: null, dbDumpUpload: { name: file } })
    expect(waitingFiles(project.id)).toEqual([file])
  })

  it.each([
    ['an empty file', '', 'The dump is empty.'],
    ['a bzip2 archive', Buffer.from('BZh91AY&SY\x00\x00\x00\x00', 'latin1'), NOT_SQL],
    ['a gzipped tar archive', gzipSync(Buffer.concat([Buffer.from('dump.sql'), Buffer.alloc(504)])), NOT_SQL],
    ['a damaged gzip file', Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.alloc(64, 0xff)]), 'The gzip file is damaged.'],
    ['a zip without a .sql file', zipOf({ 'notes.txt': 'nothing' }), 'The zip holds no .sql file.'],
    ['a UTF-16 dump', Buffer.from(`\uFEFF${MYSQL_DUMP}`, 'utf16le'), 'The dump is UTF-16, as PowerShell\'s ">" writes it. Export it as UTF-8.'],
    ['a PostgreSQL custom-format dump', Buffer.from('PGDMP\x01\x0e\x00\x04\x08', 'latin1'), 'A custom-format pg_dump. Export plain SQL: pg_dump without -F.'],
    ['a PostgreSQL dump for a MySQL project', PG_DUMP, 'A PostgreSQL dump, but the project uses MySQL or MariaDB.'],
  ])('refuses %s with the reason', async (_name, body, reason) => {
    const project = makeProject()
    const res = await upload(dumpHandler, `/projects/${project.id}/x?name=dump.sql.gz`, body)
    expect(res.status).toBe(422)
    expect(res.json).toMatchObject({ statusMessage: reason })
    expect(requireProject(project.id).dbDumpPath).toBeNull()
    expect(readdirSync(projectDumpDir(project.id))).toEqual([])
  })

  it('refuses a MySQL dump for a PostgreSQL project and takes a PostgreSQL one', async () => {
    const project = postgresProject()
    const refused = await upload(dumpHandler, `/projects/${project.id}/x?name=dump.sql`, MYSQL_DUMP)
    expect(refused.status).toBe(422)
    expect(refused.json).toMatchObject({ statusMessage: 'A MySQL or MariaDB dump, but the project uses PostgreSQL.' })
    expect((await upload(dumpHandler, `/projects/${project.id}/x?name=dump.sql`, PG_DUMP)).status).toBe(200)
  })

  it('keeps the upload that waits when one under the same name is refused', async () => {
    const project = makeProject()
    const path = `/projects/${project.id}/x?name=dump.sql`
    await upload(dumpHandler, path, MYSQL_DUMP)
    expect((await upload(dumpHandler, path, Buffer.from('PGDMP\x01\x0e\x00', 'latin1'))).status).toBe(422)
    expect(readFileSync(join(waitingDir(project.id), 'dump.sql'), 'utf8')).toBe(MYSQL_DUMP)
    expect(readdirSync(projectDumpDir(project.id))).toEqual(['waiting'])
  })
})

describe('an uploaded dump that waits for its import', () => {
  const DUMP = [
    'CREATE TABLE `entries` (`id` int NOT NULL, `title` varchar(255));',
    'INSERT INTO `entries` VALUES (1,\'Home\');',
    'CREATE TABLE `subscribers` (`id` int NOT NULL, `email` varchar(255));',
    'CREATE TABLE `members` (`id` int NOT NULL, `password_hash` varchar(255));',
    'CREATE TABLE `wp_users` (`ID` int NOT NULL, `user_login` varchar(60));',
    'CREATE TABLE `wp_usermeta` (`umeta_id` int NOT NULL, `meta_value` longtext);',
    '',
  ].join('\n')
  const ready = { state: 'ready', volume: 'knecht-base-1-old-mariadb', database: 'mariadb:11.8', builtAt: '2026-11-13T00:00:00.000Z' } as const
  const at = (projectId: number) => ({ route: '/projects/:id/x', path: `/projects/${projectId}/x` })

  async function tablesOf(projectId: number) {
    return vi.waitFor(async () => {
      const res = await callRoute(uploadGetHandler, { ...at(projectId), method: 'GET' })
      expect(res.json).toMatchObject({ reading: false })
      return res.json as { name: string, size: number, tables: { accounts: { name: string }[], other: { name: string }[], groups: { id: string, tables: { name: string, reason?: string }[] }[] } }
    })
  }

  async function waitingProject() {
    const project = makeProject({ framework: 'wordpress' })
    await upload(dumpHandler, `/projects/${project.id}/x?name=site.sql`, DUMP)
    await tablesOf(project.id)
    return project
  }

  it('leaves the dump and the base of the project in use', async () => {
    const project = makeProject({ dbDumpPath: '/elsewhere/old.sql.gz' })
    setProjectDbBase(project.id, ready)
    const res = await upload(dumpHandler, `/projects/${project.id}/x?name=new.sql`, DUMP)
    expect(res.json).toMatchObject({ dbDumpPath: '/elsewhere/old.sql.gz', dbBase: ready, dbDumpUpload: { name: 'new.sql', size: DUMP.length } })
    expect(requireProject(project.id)).toMatchObject({ dbDumpPath: '/elsewhere/old.sql.gz', dbBase: ready })
    expect(importUpload).not.toHaveBeenCalled()
  })

  it('lists its tables once it is read, sorted by what they hold', async () => {
    const project = makeProject({ framework: 'wordpress' })
    await upload(dumpHandler, `/projects/${project.id}/x?name=site.sql`, DUMP)
    const read = await tablesOf(project.id)
    expect(read).toMatchObject({ name: 'site.sql', size: DUMP.length, tables: { complete: true } })
    expect(read.tables.accounts.map(t => t.name).sort()).toEqual(['members', 'wp_usermeta', 'wp_users'])
    expect(read.tables.groups).toMatchObject([{ id: 'maybe', tables: [{ name: 'subscribers', reason: 'column email' }] }])
    expect(read.tables.other.map(t => t.name)).toEqual(['entries'])
  })

  it('keeps what it read next to the file, and reads the file again when that is gone', async () => {
    const kept = makeProject()
    mkdirSync(waitingDir(kept.id), { recursive: true })
    writeFileSync(join(waitingDir(kept.id), 'site.sql'), DUMP)
    writeFileSync(join(waitingDir(kept.id), '.tables.json'), JSON.stringify({ complete: true, tables: [{ name: 'from_the_note', columns: [], bytes: 1, emails: false }] }))
    const known = await callRoute(uploadGetHandler, { ...at(kept.id), method: 'GET' })
    expect(known.json).toMatchObject({ reading: false, tables: { other: [{ name: 'from_the_note' }] } })

    const restarted = makeProject()
    mkdirSync(waitingDir(restarted.id), { recursive: true })
    writeFileSync(join(waitingDir(restarted.id), 'site.sql'), DUMP)
    const first = await callRoute(uploadGetHandler, { ...at(restarted.id), method: 'GET' })
    expect(first.json).toEqual({ name: 'site.sql', size: DUMP.length, reading: true, tables: null })
    expect((await tablesOf(restarted.id)).tables.other.map(t => t.name)).toContain('entries')
    expect(existsSync(join(waitingDir(restarted.id), '.tables.json'))).toBe(true)
  })

  it('is replaced by the next upload', async () => {
    const project = await waitingProject()
    await upload(dumpHandler, `/projects/${project.id}/x?name=other.sql`, 'CREATE TABLE `pages` (`id` int);\n')
    expect(waitingFiles(project.id)).toEqual(['other.sql'])
    const read = await tablesOf(project.id)
    expect(read.name).toBe('other.sql')
    expect(read.tables.other.map(t => t.name)).toEqual(['pages'])
  })

  it('can be discarded', async () => {
    const project = await waitingProject()
    const res = await callRoute(uploadDeleteHandler, { ...at(project.id), method: 'DELETE' })
    expect(res.json).toMatchObject({ dbDumpUpload: null })
    expect(existsSync(waitingDir(project.id))).toBe(false)
    expect((await callRoute(uploadGetHandler, { ...at(project.id), method: 'GET' })).status).toBe(404)
  })

  it('is imported with the tables to empty, each named once', async () => {
    const project = await waitingProject()
    const res = await callRoute(importHandler, { ...at(project.id), body: { tables: ['subscribers', 'entries', 'subscribers'] } })
    expect(res.status).toBe(200)
    expect(importUpload).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: project.id }),
      expect.objectContaining({ name: 'site.sql', path: join(waitingDir(project.id), 'site.sql') }),
      ['subscribers', 'entries'],
    )
  })

  it.each([
    ['a table that holds accounts by a column', 'members', 'members holds accounts and is never emptied.'],
    ['an account table of the stack', 'wp_users', 'wp_users holds accounts and is never emptied.'],
    ['a table the dump does not have', 'ghost', 'ghost is not a table of this dump.'],
  ])('refuses to empty %s', async (_case, table, reason) => {
    const project = await waitingProject()
    const res = await callRoute(importHandler, { ...at(project.id), body: { tables: ['entries', table] } })
    expect(res.status).toBe(422)
    expect(res.json).toMatchObject({ statusMessage: reason })
    expect(importUpload).not.toHaveBeenCalled()
  })

  it('is not imported before it is read, nor when there is none', async () => {
    const project = makeProject()
    expect((await callRoute(importHandler, { ...at(project.id), body: { tables: [] } })).status).toBe(404)
    mkdirSync(waitingDir(project.id), { recursive: true })
    writeFileSync(join(waitingDir(project.id), 'site.sql'), DUMP)
    const res = await callRoute(importHandler, { ...at(project.id), body: { tables: [] } })
    expect(res.status).toBe(409)
    expect(res.json).toMatchObject({ statusMessage: 'Knecht is still reading the dump.' })
    expect(importUpload).not.toHaveBeenCalled()
  })

  it('cannot be replaced or discarded while it is imported', async () => {
    const project = await waitingProject()
    setProjectDbBase(project.id, { state: 'building', builder: 'knecht-base-x', step: 'importing', replacing: { prior: null } })
    expect((await upload(dumpHandler, `/projects/${project.id}/x?name=other.sql`, DUMP)).status).toBe(409)
    expect((await callRoute(uploadDeleteHandler, { ...at(project.id), method: 'DELETE' })).status).toBe(409)
    expect((await callRoute(importHandler, { ...at(project.id), body: { tables: [] } })).status).toBe(409)
    expect(waitingFiles(project.id)).toEqual(['site.sql'])
    expect(readdirSync(projectDumpDir(project.id))).toEqual(['waiting'])
  })

  it.each([
    ['the next upload', (id: number) => upload(dumpHandler, `/projects/${id}/x?name=other.sql`, DUMP)],
    ['discarding it', (id: number) => callRoute(uploadDeleteHandler, { ...at(id), method: 'DELETE' })],
  ])('forgets why its import failed with %s', async (_case, act) => {
    const project = await waitingProject()
    setProjectDbBase(project.id, { ...ready, replaceFailed: { error: 'boom' } })
    await act(project.id)
    expect(requireProject(project.id).dbBase).toEqual(ready)
  })
})

describe('editing the dump already in use', () => {
  const DUMP = [
    'CREATE TABLE `entries` (`id` int NOT NULL, `title` varchar(255));',
    'INSERT INTO `entries` VALUES (1,\'Home\');',
    'CREATE TABLE `subscribers` (`id` int NOT NULL, `email` varchar(255));',
    'CREATE TABLE `wp_users` (`ID` int NOT NULL, `user_login` varchar(60));',
    'CREATE TABLE `wp_usermeta` (`umeta_id` int NOT NULL, `meta_value` longtext);',
    '',
  ].join('\n')
  const at = (projectId: number) => ({ route: '/projects/:id/x', path: `/projects/${projectId}/x` })

  function projectWithActiveDump() {
    const project = makeProject({ framework: 'wordpress', dbDumpPath: 'site.sql' })
    const file = join(projectDumpDir(project.id), 'site.sql')
    mkdirSync(projectDumpDir(project.id), { recursive: true })
    writeFileSync(file, DUMP)
    return { project, file }
  }

  it('lists the tables of the active dump, and returns 404 when there is none', async () => {
    const empty = makeProject()
    expect((await callRoute(tablesGetHandler, { ...at(empty.id), method: 'GET' })).status).toBe(404)

    const { project } = projectWithActiveDump()
    const res = await callRoute(tablesGetHandler, { ...at(project.id), method: 'GET' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ name: 'site.sql', size: DUMP.length, tables: { complete: true } })
    const body = res.json as { tables: { accounts: { name: string }[], groups: { id: string, tables: { name: string }[] }[], other: { name: string }[] } }
    expect(body.tables.accounts.map(t => t.name).sort()).toEqual(['wp_usermeta', 'wp_users'])
    expect(body.tables.groups).toMatchObject([{ id: 'maybe', tables: [{ name: 'subscribers' }] }])
    expect(body.tables.other.map(t => t.name)).toEqual(['entries'])
  })

  it('empties selected tables on the active dump and refuses empty selections or accounts', async () => {
    const { project, file } = projectWithActiveDump()
    expect((await callRoute(importHandler, { ...at(project.id), body: { tables: [], source: 'current' } })).status).toBe(400)
    expect((await callRoute(importHandler, { ...at(project.id), body: { tables: ['wp_users'], source: 'current' } })).status).toBe(422)

    const res = await callRoute(importHandler, { ...at(project.id), body: { tables: ['subscribers'], source: 'current' } })
    expect(res.status).toBe(200)
    expect(importUpload).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: project.id }),
      expect.objectContaining({ name: 'site.sql', path: file, current: true }),
      ['subscribers'],
    )
  })
})

describe('POST /api/projects/:id/shared', () => {
  it('unpacks a streamed zip into the shared folder and cleans up the upload', async () => {
    const project = makeProject()
    updateProjectConfig(project.id, { sharedFolders: ['web/uploads'] })
    const zip = new AdmZip()
    zip.addFile('uploads/a.txt', Buffer.from('hello'))
    const res = await upload(sharedHandler, `/projects/${project.id}/x?path=web/uploads`, zip.toBuffer())
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ folder: 'web/uploads', files: 1 })
    expect(readFileSync(join(projectSharedDir(project.id), 'web/uploads/a.txt'), 'utf8')).toBe('hello')
    expect(existsSync(join(projectSharedDir(project.id), 'web/uploads/uploads'))).toBe(false)
  })

  it('rejects a body that is not a zip', async () => {
    const project = makeProject()
    updateProjectConfig(project.id, { sharedFolders: ['web/uploads'] })
    const res = await upload(sharedHandler, `/projects/${project.id}/x?path=web/uploads`, 'nope')
    expect(res.status).toBe(400)
  })
})
