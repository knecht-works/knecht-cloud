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
const emptyDumpTables = vi.fn()
vi.mock('#server/daemon/db-base', async original => ({ ...await original<typeof import('#server/daemon/db-base')>(), emptyDumpTables }))

const { requireProject, setProjectDbState, updateProjectConfig } = await import('#server/stores/projects')
const { projectDumpDir, projectSharedDir } = await import('#server/utils/storage')
const dumpHandler = (await import('#server/api/projects/[id]/dump.post')).default
const deleteHandler = (await import('#server/api/projects/[id]/dump.delete')).default
const tablesHandler = (await import('#server/api/projects/[id]/dump/tables.get')).default
const emptyHandler = (await import('#server/api/projects/[id]/dump/empty.post')).default
const sharedHandler = (await import('#server/api/projects/[id]/shared.post')).default

beforeEach(() => {
  emptyDumpTables.mockReset()
})

function upload(handler: EventHandler, path: string, body: string | Uint8Array | ReadableStream, headers: Record<string, string> = {}) {
  return callRoute(handler, { route: '/projects/:id/x', path, body, headers: { 'content-type': 'application/octet-stream', ...headers } })
}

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
    expect((await chunk(dumpHandler, path, ';', 14, 15)).status).toBe(200)
    const dump = requireProject(project.id).dbDumpPath!
    expect(readFileSync(dump, 'utf8')).toBe('CREATE TABLE t;')
    expect(readdirSync(join(dump, '..'))).toEqual(['parts.sql'])
  })

  it('accepts a chunk again after a failed attempt left part of it behind', async () => {
    const project = makeProject()
    const path = `/projects/${project.id}/x?name=retry.sql`
    await chunk(dumpHandler, path, 'CREATE ', 0, 15)
    await chunk(dumpHandler, path, 'TAB', 7, 15)
    expect((await chunk(dumpHandler, path, 'TABLE t', 7, 15)).status).toBe(204)
    expect((await chunk(dumpHandler, path, ';', 14, 15)).status).toBe(200)
    expect(readFileSync(requireProject(project.id).dbDumpPath!, 'utf8')).toBe('CREATE TABLE t;')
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
    const dump = requireProject(project.id).dbDumpPath!
    expect(readdirSync(join(dump, '..'))).toEqual([file])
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

  it('keeps the dump in use when an upload under the same name is refused', async () => {
    const project = makeProject()
    const path = `/projects/${project.id}/x?name=dump.sql`
    await upload(dumpHandler, path, MYSQL_DUMP)
    expect((await upload(dumpHandler, path, Buffer.from('PGDMP\x01\x0e\x00', 'latin1'))).status).toBe(422)
    expect(readFileSync(requireProject(project.id).dbDumpPath!, 'utf8')).toBe(MYSQL_DUMP)
  })
})

describe('a dump uploaded again under the same name', () => {
  it.each([
    ['replaces the one in use', false],
    ['becomes the dump when the old one is deleted during the upload', true],
  ])('%s', async (_name, deleted) => {
    const project = makeProject()
    const path = `/projects/${project.id}/x?name=site.sql`
    await upload(dumpHandler, path, 'CREATE TABLE old (id int);')
    const importing = requireProject(project.id).dbBuild
    await chunk(dumpHandler, path, 'CREATE ', 0, 15)
    if (deleted) await callRoute(deleteHandler, { route: '/projects/:id/x', path, method: 'DELETE' })
    expect((await chunk(dumpHandler, path, 'TABLE t;', 7, 15)).status).toBe(200)
    const { dbDumpPath, dbBuild } = requireProject(project.id)
    expect(readFileSync(dbDumpPath!, 'utf8')).toBe('CREATE TABLE t;')
    await vi.waitFor(() => expect(readdirSync(projectDumpDir(project.id))).toEqual(['site.sql']))
    expect(dbBuild).toMatchObject({ from: 'dump' })
    expect(dbBuild).not.toEqual(importing)
  })
})

describe('the tables of the dump in use', () => {
  const DUMP = [
    'CREATE TABLE `entries` (`id` int NOT NULL, `title` varchar(255));',
    'INSERT INTO `entries` VALUES (1,\'Home\');',
    'CREATE TABLE `sessions` (`id` varchar(255) NOT NULL);',
    'CREATE TABLE `subscribers` (`id` int NOT NULL, `email` varchar(255));',
    'CREATE TABLE `members` (`id` int NOT NULL, `password_hash` varchar(255));',
    '',
  ].join('\n')
  const at = (projectId: number) => ({ route: '/projects/:id/x', path: `/projects/${projectId}/x` })
  const empty = (projectId: number, tables: string[]) => callRoute(emptyHandler, { ...at(projectId), body: { tables } })

  function projectWithDump() {
    const project = makeProject()
    const file = join(projectDumpDir(project.id), 'site.sql')
    mkdirSync(projectDumpDir(project.id), { recursive: true })
    writeFileSync(file, DUMP)
    updateProjectConfig(project.id, { dbDumpPath: file })
    return { project, file }
  }

  it('are listed, sorted by what they hold', async () => {
    const { project } = projectWithDump()
    const res = await callRoute(tablesHandler, { ...at(project.id), method: 'GET' })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ name: 'site.sql', size: DUMP.length, tables: { complete: true } })
    const { tables } = res.json as { tables: { groups: { id: string, tables: { name: string, reason?: string }[] }[], other: { name: string }[] } }
    expect(tables.groups).toMatchObject([
      { id: 'personal', tables: [{ name: 'members', reason: 'column password_hash' }, { name: 'subscribers', reason: 'column email' }] },
      { id: 'ephemeral', tables: [{ name: 'sessions' }] },
    ])
    expect(tables.other.map(t => t.name)).toEqual(['entries'])
  })

  it('are read again once the dump changed', async () => {
    const { project, file } = projectWithDump()
    await callRoute(tablesHandler, { ...at(project.id), method: 'GET' })
    writeFileSync(file, 'CREATE TABLE `pages` (`id` int);\n')
    const res = await callRoute(tablesHandler, { ...at(project.id), method: 'GET' })
    expect((res.json as { tables: { other: { name: string }[] } }).tables.other.map(t => t.name)).toEqual(['pages'])
  })

  it('are emptied, each named once', async () => {
    const { project } = projectWithDump()
    const res = await empty(project.id, ['subscribers', 'entries', 'subscribers'])
    expect(res.status).toBe(200)
    expect(emptyDumpTables).toHaveBeenCalledExactlyOnceWith(project.id, ['subscribers', 'entries'])
  })

  it.each([
    ['no table', [], 400, 'Select at least one table to empty.'],
    ['a table the dump does not have', ['entries', 'ghost'], 422, 'ghost is not a table of this dump.'],
  ])('are not emptied with %s selected', async (_case, tables, status, statusMessage) => {
    const { project } = projectWithDump()
    const res = await empty(project.id, tables)
    expect(res.status).toBe(status)
    expect(res.json).toMatchObject({ statusMessage })
    expect(emptyDumpTables).not.toHaveBeenCalled()
  })

  it('are emptied while the dump is still imported as it is', async () => {
    const { project } = projectWithDump()
    setProjectDbState(project.id, { dbBuild: { from: 'dump', state: 'running', builder: 'knecht-base-x', step: 'importing' } })
    expect((await empty(project.id, ['entries'])).status).toBe(200)
    expect(emptyDumpTables).toHaveBeenCalledOnce()
  })

  it('are not emptied while a session database is copied', async () => {
    const { project } = projectWithDump()
    setProjectDbState(project.id, { dbBuild: { from: 'session', sessionId: 1, state: 'running', builder: 'knecht-base-x', step: 'copying' } })
    const res = await empty(project.id, ['entries'])
    expect(res.status).toBe(409)
    expect(emptyDumpTables).not.toHaveBeenCalled()
  })

  it('are not found for a project without a dump', async () => {
    const project = makeProject()
    expect((await callRoute(tablesHandler, { ...at(project.id), method: 'GET' })).status).toBe(404)
    expect((await empty(project.id, ['entries'])).status).toBe(404)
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
