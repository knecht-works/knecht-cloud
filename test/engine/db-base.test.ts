import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { Writable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import AdmZip from 'adm-zip'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeProject, makeSession } from '../helpers/db'

const commands: string[] = []
const failing = new Set<string>()
const missingVolumes = new Set<string>()
const runningDbs = new Set<string>()
const builderMysqlDir: Record<string, string>[] = []
let importGate: Promise<void> | null = null
let exportGate: Promise<void> | null = null
let stopGate: Promise<void> | null = null
const imported: string[] = []
const sqlScripts: string[] = []
const stillFilled = new Set<string>()
let dbTables: Record<string, string[]> = {}
const hex = (text: string) => Buffer.from(text).toString('hex')
// The tables of the builder's database as the db client prints them: hex fields, one line per table.
function listedTables(postgres: boolean): string {
  return Object.keys(dbTables).map(name => (postgres ? name.split('.').map(hex) : [hex(name)]).join('\t')).join('\n')
}
interface RunOptions { cwd?: string, cancelSignal?: AbortSignal, input?: string }
async function run(file: string, args: string[], options?: RunOptions) {
  const line = [file, ...args].join(' ')
  commands.push(line)
  const packed = args.indexOf('-czf')
  if (packed >= 0) {
    const toMount = args.find(a => a.endsWith(':/to'))!.slice(0, -':/to'.length)
    writeFileSync(join(toMount, basename(args[packed + 1]!)), '')
  }
  const gate = args[0] === 'import-db' ? importGate : args[0] === 'export-db' ? exportGate : file === 'docker' && args[0] === 'stop' ? stopGate : null
  if (gate) {
    options?.cancelSignal?.throwIfAborted()
    await Promise.race([gate, new Promise((_, reject) => options?.cancelSignal?.addEventListener('abort', () => reject(new Error('cancelled'))))])
  }
  if (line === 'ddev start -y' && options?.cwd) {
    const dir = join(options.cwd, '.ddev', 'mysql')
    if (existsSync(dir)) builderMysqlDir.push(Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name), 'utf8')])))
  }
  if (failing.has(line) || failing.has(`${file} ${args[0]}`) || (args[0] === 'volume' && args[1] === 'inspect' && missingVolumes.has(args[2]!))) {
    throw Object.assign(new Error(`${line} failed`), { stderr: 'Error: boom: the import broke\nUsage:\n  ddev import-db [project] [flags]\n\nGlobal Flags:\n      --skip-hooks    If true, any hook normally run by the command will be skipped.' })
  }
  if (args[0] === 'exec' && options?.input) {
    sqlScripts.push(options.input)
    if (options.input.includes('information_schema')) return { stdout: listedTables(args.includes('psql')) }
    const checks = [...options.input.matchAll(/SELECT (\d+), CASE WHEN EXISTS \(SELECT 1 FROM (.+?)\)/g)]
    return { stdout: checks.map(([, index, table]) => `${index}\t${stillFilled.has(table!) ? 1 : 0}`).join('\n') }
  }
  const exported = args.find(a => a.startsWith('--file='))
  if (args[0] === 'export-db' && exported) writeFileSync(exported.slice('--file='.length), 'dump')
  if (args[0] === 'inspect' && args[2] === '{{.State.Running}}') return { stdout: String(runningDbs.has(args[3]!)) }
  if (args[0] === 'inspect' && args[2] === '{{.State.Health.Status}}') return { stdout: 'healthy' }
  if (args.includes('sh')) return { stdout: 'mysql_8.0\n' }
  return { stdout: '' }
}
vi.mock('execa', () => ({
  execa: (file: string, args: string[], options?: RunOptions) => Object.assign(run(file, args, options), {
    stdin: new Writable({
      write(chunk: Buffer, _encoding, done) {
        imported.push(chunk.toString())
        done()
      },
    }),
  }),
}))
const readDir = vi.fn(async (_repo: unknown, _dir: string, _ref?: string): Promise<Record<string, string>> => ({}))
vi.mock('#server/git', () => ({
  gitProvider: () => ({ readDir }),
}))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

const { archiveDbVolume, cancelDbBaseBuild, cloneDbBase, failInterruptedDbBases, emptyDumpTables, replaceDbBaseWithSession, restoreDbVolume, sessionDbBase, startDbBaseBuild, waitForDbBaseBuild, dropDbBase } = await import('#server/daemon/db-base')
const { keptDbBaseVolumes } = await import('#server/daemon/gc')
const { stepTimeout } = await import('#server/daemon/step-timeout')
const { deleteProjectCascade, getProject, setProjectDbBase, updateProjectConfig } = await import('#server/stores/projects')
const { projectDumpDir, sessionArchiveDir } = await import('#server/utils/storage')

function checkout(config: string): string {
  const dir = join(projectDumpDir(0), '..', `checkout-${Math.random().toString(36).slice(2)}`)
  mkdirSync(join(dir, '.ddev'), { recursive: true })
  writeFileSync(join(dir, '.ddev', 'config.yaml'), config)
  return dir
}

function projectWithDump(name = 'db.sql.gz', content: string | Buffer = gzipSync('CREATE TABLE t;')) {
  const project = makeProject({ dbDumpPath: `/elsewhere/${name}`, ddevEnv: { webserver: null, phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null } })
  writeFileSync(join(projectDumpDir(project.id), name), content)
  return project
}

async function settled(projectId: number) {
  await vi.waitFor(() => expect(getProject(projectId)?.dbBase?.state).not.toBe('building'))
  return getProject(projectId)!.dbBase!
}

beforeEach(() => {
  commands.length = 0
  failing.clear()
  missingVolumes.clear()
  runningDbs.clear()
  importGate = null
  exportGate = null
  stopGate = null
  imported.length = 0
  sqlScripts.length = 0
  stillFilled.clear()
  dbTables = {}
})

describe('sessionDbBase', () => {
  const ready = { state: 'ready', volume: 'knecht-base-1-x-mariadb', database: 'mariadb:11.8', builtAt: '2026-11-13T00:00:00.000Z' } as const
  const site = () => checkout('name: site\n')

  it('hands out the base to a session on the same database', async () => {
    const project = makeProject()
    setProjectDbBase(project.id, ready)
    expect(await sessionDbBase(project.id, site(), () => {})).toEqual({ volume: ready.volume, database: 'mariadb:11.8' })
  })

  it('takes ddev\'s default database for a config that names a version without a type, as ddev does', async () => {
    const project = makeProject()
    setProjectDbBase(project.id, ready)
    const versionOnly = checkout('name: site\ndatabase:\n  version: "10.6"\n')
    expect(await sessionDbBase(project.id, versionOnly, () => {})).toEqual({ volume: ready.volume, database: 'mariadb:11.8' })
  })

  it('gives up when the project was disconnected meanwhile', async () => {
    const project = projectWithDump()
    const dir = site()
    deleteProjectCascade(project.id, [])
    await expect(sessionDbBase(project.id, dir, () => {})).rejects.toThrow('The project no longer exists.')
    expect(commands).not.toContain('ddev start -y')
  })

  it('refuses a session that pins another database version', async () => {
    const project = projectWithDump()
    setProjectDbBase(project.id, ready)
    const pinned = checkout('name: site\ndatabase:\n  type: mariadb\n  version: "10.11"\n')
    await expect(sessionDbBase(project.id, pinned, () => {})).rejects.toThrow('This branch uses mariadb:10.11, but the dump was imported into mariadb:11.8.')
    expect(getProject(project.id)!.dbBase).toEqual(ready)
  })

  it('fails with the error of a failed import instead of importing again', async () => {
    const project = projectWithDump()
    setProjectDbBase(project.id, { state: 'failed', error: 'ERROR 1064 (42000) at line 3: You have an error in your SQL syntax' })
    await expect(sessionDbBase(project.id, site(), () => {})).rejects.toThrow('Dump import failed: ERROR 1064 (42000) at line 3')
    expect(commands).not.toContain('ddev start -y')
  })

  it.each([
    ['was never imported', () => {}],
    ['was interrupted by a restart', async (projectId: number) => {
      setProjectDbBase(projectId, { state: 'building', builder: 'knecht-base-gone', step: 'importing' })
      await failInterruptedDbBases()
    }],
    ['lost its volume', (projectId: number) => {
      setProjectDbBase(projectId, ready)
      missingVolumes.add(ready.volume)
    }],
    ['holds a database version the project has moved on from', (projectId: number) => {
      setProjectDbBase(projectId, { ...ready, database: 'mariadb:10.6' })
    }],
  ])('imports the dump again and waits for it when the base %s', async (_name, arrange) => {
    const project = projectWithDump()
    await arrange(project.id)
    const log: string[] = []
    const base = await sessionDbBase(project.id, site(), text => log.push(text))
    expect(getProject(project.id)!.dbBase).toMatchObject({ state: 'ready', volume: base.volume, database: 'mariadb:11.8' })
    expect(base.volume).not.toBe(ready.volume)
    expect(log.join('')).toContain('Importing the dump first')
  })

  it('fails with the error of the import it started', async () => {
    const project = projectWithDump()
    failing.add('ddev import-db')
    await expect(sessionDbBase(project.id, site(), () => {})).rejects.toThrow('Dump import failed: boom: the import broke')
  })

  it('waits for an import that is already running instead of starting another', async () => {
    const project = projectWithDump()
    let open = () => {}
    importGate = new Promise<void>(resolve => (open = resolve))
    const builder = (startDbBaseBuild(project.id)!.dbBase as { builder: string }).builder
    const waiting = sessionDbBase(project.id, site(), () => {})
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'importing' }))
    open()
    expect((await waiting).volume).toBe(`${builder}-mariadb`)
    expect(commands.filter(c => c === 'ddev start -y')).toHaveLength(1)
  })

  it('does not count the wait for the import against the step that boots the session', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const project = projectWithDump()
      let open = () => {}
      importGate = new Promise<void>(resolve => (open = resolve))
      const timeout = stepTimeout(60)
      const booting = timeout.run(() => sessionDbBase(project.id, site(), () => {}, timeout.signal))
      await vi.advanceTimersByTimeAsync(90_000)
      expect(timeout.signal.aborted).toBe(false)
      open()
      await expect(booting).resolves.toMatchObject({ database: 'mariadb:11.8' })
      timeout.clear()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('gives up when the import it waited for is cancelled', async () => {
    const project = projectWithDump()
    importGate = new Promise<void>(() => {})
    startDbBaseBuild(project.id)
    const waiting = sessionDbBase(project.id, site(), () => {})
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'importing' }))
    dropDbBase(project.id)
    await expect(waiting).rejects.toThrow('did not finish')
  })
})

describe('cloneDbBase', () => {
  it('replaces the session volume with a copy of the base under ddev\'s own name and label', async () => {
    await cloneDbBase(7, { volume: 'knecht-base-1-x-mariadb', database: 'mariadb:11.8' })
    expect(commands).toEqual([
      'docker volume rm -f knecht-run-7-mariadb',
      'docker volume create --label com.docker.compose.project=ddev-knecht-run-7 knecht-run-7-mariadb',
      'docker run --rm --user 0:0 --entrypoint cp -v knecht-base-1-x-mariadb:/from:ro -v knecht-run-7-mariadb:/to ddev/ddev-webserver:test -a --reflink=auto /from/. /to/',
    ])
  })
})

describe('database volume archive', () => {
  it('packs the session\'s db volume, whichever database it holds', async () => {
    const dir = join(projectDumpDir(0), '..', 'archive-pack')
    mkdirSync(dir, { recursive: true })
    missingVolumes.add('knecht-run-8-mariadb')
    await archiveDbVolume(8, dir)
    expect(commands.at(-1)).toMatch(new RegExp(`^docker run --rm --user 0:0 --entrypoint tar -v knecht-run-8-postgres:/from:ro -v ${dir}:/to ddev/ddev-webserver:test -czf /to/db-postgres\\.tar\\.gz\\.[0-9a-f-]+\\.partial -C /from \\.$`))
    expect(readdirSync(dir)).toEqual(['db-postgres.tar.gz'])
  })

  it('unpacks an archive into a fresh volume of the same kind', async () => {
    await restoreDbVolume(9, '/archives/run-9/db-mariadb.tar.gz')
    expect(commands).toEqual([
      'docker volume rm -f knecht-run-9-mariadb',
      'docker volume create --label com.docker.compose.project=ddev-knecht-run-9 knecht-run-9-mariadb',
      'docker run --rm --user 0:0 --entrypoint tar -v /archives/run-9:/from:ro -v knecht-run-9-mariadb:/to ddev/ddev-webserver:test -xzf /from/db-mariadb.tar.gz -C /to',
    ])
  })
})

describe('startDbBaseBuild', () => {
  it('builds under the repo\'s own MySQL settings from the default branch, with the import tuning last', async () => {
    const project = projectWithDump()
    readDir.mockResolvedValueOnce({ 'case.cnf': '[mysqld]\nlower_case_table_names = 1\n', 'README.md': 'not a config' })
    builderMysqlDir.length = 0
    startDbBaseBuild(project.id)
    await settled(project.id)
    expect(readDir).toHaveBeenLastCalledWith(expect.objectContaining({ id: project.id }), '.ddev/mysql', 'main')
    expect(Object.keys(builderMysqlDir[0]!).sort()).toEqual(['case.cnf', 'zzz-knecht-import.cnf'])
    expect(builderMysqlDir[0]!['case.cnf']).toContain('lower_case_table_names = 1')
  })
  it('records why a build failed and removes what it started', async () => {
    const project = projectWithDump()
    failing.add('ddev import-db')
    const builder = (startDbBaseBuild(project.id)!.dbBase as { builder: string }).builder
    expect(await settled(project.id)).toEqual({ state: 'failed', error: 'boom: the import broke' })
    expect(commands).toContain(`ddev delete --omit-snapshot -y ${builder}`)
  })

  it('says so when the dump file is gone', async () => {
    const project = makeProject({ dbDumpPath: '/elsewhere/gone.sql', ddevEnv: { webserver: null, phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null } })
    startDbBaseBuild(project.id)
    expect(await settled(project.id)).toEqual({ state: 'failed', error: 'The dump file is gone from the server. Upload it again.' })
  })
})

describe('a running build', () => {
  it('streams the dump out of a zip file', async () => {
    const zip = new AdmZip()
    zip.addFile('__MACOSX/._db.sql', Buffer.from('mac metadata'))
    zip.addFile('db.sql', Buffer.from('CREATE TABLE t;\nset autocommit=0;\n'))
    imported.length = 0
    const project = projectWithDump('db.sql.zip', zip.toBuffer())
    startDbBaseBuild(project.id)
    expect(await settled(project.id)).toMatchObject({ state: 'ready' })
    expect(imported.join('')).toBe('CREATE TABLE t;\nset autocommit=1;\n')
    expect(commands).toContain('ddev import-db')
  })

  it('fails when a zip file holds no .sql dump', async () => {
    const zip = new AdmZip()
    zip.addFile('notes.txt', Buffer.from('nothing'))
    const project = projectWithDump('db.zip', zip.toBuffer())
    startDbBaseBuild(project.id)
    expect(await settled(project.id)).toEqual({ state: 'failed', error: 'The zip holds no .sql file.' })
  })

  it('fails when the dump breaks off mid-stream', async () => {
    const project = projectWithDump('db.sql.gz', gzipSync('CREATE TABLE t;').subarray(0, 12))
    startDbBaseBuild(project.id)
    expect(await settled(project.id)).toMatchObject({ state: 'failed', error: 'unexpected end of file' })
  })

  it('reads the format from the content, whatever the file is called', async () => {
    const project = projectWithDump('backup.sql', gzipSync('CREATE TABLE t;\n'))
    startDbBaseBuild(project.id)
    expect(await settled(project.id)).toMatchObject({ state: 'ready' })
    expect(imported.join('')).toBe('CREATE TABLE t;\n')
  })

  it('refuses a stored dump in a format it no longer reads before it starts a database', async () => {
    const project = projectWithDump('db.sql.bz2', Buffer.from('BZh91AY&SY\x00\x00\x00\x00', 'latin1'))
    startDbBaseBuild(project.id)
    expect(await settled(project.id)).toEqual({ state: 'failed', error: 'Not a plain SQL dump. Use .sql, .sql.gz or .zip.' })
    expect(commands).not.toContain('ddev start -y')
  })

  it('is stopped and removed when its dump is removed', async () => {
    const project = projectWithDump()
    importGate = new Promise<void>(() => {})
    const builder = (startDbBaseBuild(project.id)!.dbBase as { builder: string }).builder
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'importing' }))
    dropDbBase(project.id)
    await vi.waitFor(() => expect(commands).toContain(`ddev delete --omit-snapshot -y ${builder}`))
    expect(getProject(project.id)!.dbBase).toBeNull()
  })
})

describe('replaceDbBaseWithSession', () => {
  const ready = { state: 'ready', volume: 'knecht-base-1-old-mariadb', database: 'mariadb:11.8', builtAt: '2026-11-13T00:00:00.000Z' } as const

  function projectWithBase() {
    const project = projectWithDump()
    setProjectDbBase(project.id, ready)
    return project
  }

  it('makes a copy of the session\'s volume the base and its export the dump', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    await replaceDbBaseWithSession(session.id)
    const after = getProject(project.id)!
    const builder = (after.dbBase as { volume: string }).volume.replace(/-mariadb$/, '')
    expect(after.dbBase).toMatchObject({ state: 'ready', database: 'mysql:8.0' })
    expect(after.dbDumpSessionId).toBe(session.id)
    expect(after.dbDumpPath).toMatch(new RegExp(`/dumps/${project.id}/session-${session.id}-\\w+\\.sql\\.gz$`))
    expect(readFileSync(after.dbDumpPath!, 'utf8')).toBe('dump')
    expect(commands).toContain(`docker run --rm --user 0:0 --entrypoint cp -v knecht-run-${session.id}-mariadb:/from:ro -v ${builder}-mariadb:/to ddev/ddev-webserver:test -a --reflink=auto /from/. /to/`)
    expect(commands.filter(c => c.startsWith('docker stop'))).toEqual([`docker stop --time 3600 ddev-${builder}-db`])
    await vi.waitFor(() => expect(commands).toContain(`docker volume rm -f ${ready.volume}`))
  })

  it('pauses a running database for the copy and starts it again', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'up' })
    const db = `ddev-knecht-run-${session.id}-db`
    runningDbs.add(db)
    await replaceDbBaseWithSession(session.id)
    const copy = commands.findIndex(c => c.includes('--entrypoint cp'))
    expect(commands.indexOf(`docker stop --time 3600 ${db}`)).toBeLessThan(copy)
    expect(commands.indexOf(`docker start ${db}`)).toBeGreaterThan(copy)
  })

  it('unpacks the database of an archived session', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'archived' })
    const dir = sessionArchiveDir(session.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'db-postgres.tar.gz'), '')
    await replaceDbBaseWithSession(session.id)
    const volume = (getProject(project.id)!.dbBase as { volume: string }).volume
    expect(volume).toMatch(/-postgres$/)
    expect(commands).toContain(`docker run --rm --user 0:0 --entrypoint tar -v ${dir}:/from:ro -v ${volume}:/to ddev/ddev-webserver:test -xzf /from/db-postgres.tar.gz -C /to`)
  })

  it('refuses a session without a database and leaves the base as it was', async () => {
    const project = projectWithBase()
    const session = makeSession(project)
    missingVolumes.add(`knecht-run-${session.id}-mariadb`).add(`knecht-run-${session.id}-postgres`)
    await expect(replaceDbBaseWithSession(session.id)).rejects.toThrow('This session has no database.')
    expect(getProject(project.id)).toMatchObject({ dbBase: { ...ready, replaceFailed: { sessionId: session.id, error: 'This session has no database.' } }, dbDumpPath: '/elsewhere/db.sql.gz', dbDumpSessionId: null })
  })

  it.each([
    ['never had a base', null, { state: 'failed', error: 'boom: the import broke', interrupted: true }],
    ['failed its import', { state: 'failed', error: 'ERROR 1064' }, { state: 'failed', error: 'ERROR 1064' }],
    ['failed to empty tables without a base, so boots stay refused', { state: 'failed', error: 'boom', replaceFailed: { error: 'boom' } }, { state: 'failed', error: 'boom: the import broke' }],
    ['failed an earlier copy without a base', { state: 'failed', error: 'old', interrupted: true, replaceFailed: { sessionId: 99, error: 'old' } }, { state: 'failed', error: 'boom: the import broke', interrupted: true }],
  ] as const)('records why it failed for a project that %s', async (_case, prior, kept) => {
    const project = projectWithDump()
    setProjectDbBase(project.id, prior)
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    failing.add('ddev export-db')
    await expect(replaceDbBaseWithSession(session.id)).rejects.toThrow('boom: the import broke')
    expect(getProject(project.id)!.dbBase).toEqual({ ...kept, replaceFailed: { sessionId: session.id, error: 'boom: the import broke' } })
  })

  it('keeps the old base and dump when the export fails, and says why', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    failing.add('ddev export-db')
    await expect(replaceDbBaseWithSession(session.id)).rejects.toThrow('boom: the import broke')
    const after = getProject(project.id)!
    expect(after.dbBase).toEqual({ ...ready, replaceFailed: { sessionId: session.id, error: 'boom: the import broke' } })
    expect(after.dbDumpPath).toBe('/elsewhere/db.sql.gz')
    expect(readdirSync(projectDumpDir(project.id))).toEqual(['db.sql.gz'])
    expect(commands).not.toContain(`docker volume rm -f ${ready.volume}`)
  })

  it('is refused while a dump is importing', async () => {
    const project = projectWithDump()
    importGate = new Promise<void>(() => {})
    startDbBaseBuild(project.id)
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    expect(() => replaceDbBaseWithSession(session.id)).toThrow('The project is importing a dump.')
    dropDbBase(project.id)
  })

  it('makes a booting session wait, and keeps the old base from the garbage collection meanwhile', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    let open = () => {}
    exportGate = new Promise<void>(resolve => (open = resolve))
    const replacing = replaceDbBaseWithSession(session.id)
    const booting = sessionDbBase(project.id, checkout('name: site\ndatabase:\n  type: mysql\n  version: "8.0"\n'), () => {})
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting' }))
    expect(keptDbBaseVolumes(getProject(project.id)!.dbBase)).toEqual([ready.volume])
    open()
    await replacing
    expect(await booting).toEqual({ volume: (getProject(project.id)!.dbBase as { volume: string }).volume, database: 'mysql:8.0' })
  })

  it('puts the old base back when the run that started it is cancelled', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    exportGate = new Promise<void>(() => {})
    const run = new AbortController()
    const replacing = replaceDbBaseWithSession(session.id, () => {}, run.signal)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting' }))
    run.abort()
    await expect(replacing).rejects.toThrow('Cancelled')
    expect(getProject(project.id)!.dbBase).toEqual(ready)
  })

  it('puts the old base back when it is cancelled', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    exportGate = new Promise<void>(() => {})
    const replacing = replaceDbBaseWithSession(session.id)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting' }))
    cancelDbBaseBuild(project.id)
    await expect(replacing).rejects.toThrow('Cancelled')
    expect(getProject(project.id)!.dbBase).toEqual(ready)
    expect(getProject(project.id)!.dbDumpPath).toBe('/elsewhere/db.sql.gz')
  })

  it('drops the failure of an earlier attempt when it is cancelled', async () => {
    const project = projectWithDump()
    setProjectDbBase(project.id, { ...ready, replaceFailed: { sessionId: 1, error: 'This session has no database.' } })
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    exportGate = new Promise<void>(() => {})
    const replacing = replaceDbBaseWithSession(session.id)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting' }))
    cancelDbBaseBuild(project.id)
    await expect(replacing).rejects.toThrow('Cancelled')
    expect(getProject(project.id)!.dbBase).toEqual(ready)
  })

  it('puts the old base back after a restart of Knecht, and says why', async () => {
    const project = projectWithBase()
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    setProjectDbBase(project.id, { state: 'building', builder: 'knecht-base-gone', step: 'exporting', replacing: { sessionId: session.id, prior: ready } })
    expect(keptDbBaseVolumes(getProject(project.id)!.dbBase)).toEqual([ready.volume])
    await failInterruptedDbBases()
    expect(getProject(project.id)!.dbBase).toEqual({ ...ready, replaceFailed: { sessionId: session.id, error: 'Interrupted by a restart of Knecht' } })
    expect(commands).toContain('ddev delete --omit-snapshot -y knecht-base-gone')
  })
})

describe('emptyDumpTables', () => {
  const ready = { state: 'ready', volume: 'knecht-base-1-old-mariadb', database: 'mariadb:11.8', builtAt: '2026-11-13T00:00:00.000Z' } as const
  const DUMP = gzipSync('CREATE TABLE entries (id int);')
  const CHECK_ENTRIES = 'SELECT 0, CASE WHEN EXISTS (SELECT 1 FROM `entries`) THEN 1 ELSE 0 END;\n'

  function projectWithBase(name = 'site.sql.gz', overrides: Parameters<typeof makeProject>[0] = {}) {
    const project = projectWithDump(name, DUMP)
    updateProjectConfig(project.id, overrides)
    setProjectDbBase(project.id, ready)
    const path = join(projectDumpDir(project.id), name)
    return { project: getProject(project.id)!, dump: { path, name } }
  }

  const builderOf = (projectId: number) => (getProject(projectId)!.dbBase as { volume: string }).volume.replace(/-(mariadb|postgres)$/, '')

  it('empties the selected tables in a copy of the base, checks them and makes the export the dump', async () => {
    const { project, dump } = projectWithBase('backup.zip')
    dbTables = { entries: ['id', 'title'], entry_meta: ['entry_id'], accounts: ['id', 'login'] }
    let open = () => {}
    exportGate = new Promise<void>(resolve => (open = resolve))
    emptyDumpTables(project, dump, ['entries'])
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting', emptying: 1, replacing: { prior: ready } }))
    expect(getProject(project.id)!.dbDumpPath).toBe(project.dbDumpPath)
    expect(keptDbBaseVolumes(getProject(project.id)!.dbBase)).toEqual([ready.volume])
    open()
    expect(await settled(project.id)).toMatchObject({ state: 'ready' })

    expect(sqlScripts[1]).toBe(`SET FOREIGN_KEY_CHECKS = 0;\nTRUNCATE TABLE \`entries\`;\n${CHECK_ENTRIES}`)
    expect(sqlScripts).toHaveLength(2)
    const after = getProject(project.id)!
    const builder = builderOf(project.id)
    expect(after.dbDumpPath).toBe(join(projectDumpDir(project.id), 'backup.sql.gz'))
    expect(readFileSync(after.dbDumpPath!, 'utf8')).toBe('dump')
    expect(after.dbDumpSessionId).toBeNull()
    expect(readdirSync(projectDumpDir(project.id))).toEqual(['backup.sql.gz'])
    const copy = commands.find(c => c.includes('--entrypoint cp'))!
    expect(copy).toContain(`-v ${ready.volume}:/from:ro -v ${builder}-mariadb:/to`)
    expect(commands).not.toContain('ddev import-db')
    const order = [copy, 'ddev start -y', `docker exec -i ddev-${builder}-db sh -c exec "$(command -v mariadb || command -v mysql)" -udb -pdb --batch --skip-column-names db`, `ddev export-db --file=${after.dbDumpPath}.${builder}.exporting`, `docker stop --time 3600 ddev-${builder}-db`]
    expect(order.map(c => commands.indexOf(c))).toEqual(order.map(c => commands.indexOf(c)).sort((a, b) => a - b))
    expect(order.every(c => commands.includes(c))).toBe(true)
    await vi.waitFor(() => expect(commands).toContain(`docker volume rm -f ${ready.volume}`))
  })

  it('writes the export over a dump that already carries its name', async () => {
    const { project, dump } = projectWithBase()
    dbTables = { entries: ['id'] }
    emptyDumpTables(project, dump, ['entries'])
    expect(await settled(project.id)).toMatchObject({ state: 'ready' })
    expect(getProject(project.id)!.dbDumpPath).toBe(dump.path)
    expect(readFileSync(dump.path, 'utf8')).toBe('dump')
  })

  it('deletes the rows on PostgreSQL with the foreign keys off, so no other table loses rows', async () => {
    const { project, dump } = projectWithBase('site.sql.gz', { ddevEnv: { webserver: null, phpVersion: null, dbType: 'postgres', dbVersion: '17', nodeVersion: null, packageManager: null } })
    setProjectDbBase(project.id, { ...ready, volume: 'knecht-base-1-old-postgres', database: 'postgres:17' })
    dbTables = { 'public.entries': ['id'], 'public.entry_meta': ['entry_id'], 'shop.Order "Items"': ['id'] }
    emptyDumpTables(getProject(project.id)!, dump, ['entries', 'shop.Order "Items"'])
    expect(await settled(project.id)).toMatchObject({ state: 'ready', database: 'postgres:17' })
    expect(sqlScripts[1]).toBe([
      'SET session_replication_role = replica;',
      'DELETE FROM "public"."entries";',
      'DELETE FROM "shop"."Order ""Items""";',
      'VACUUM FULL "public"."entries";',
      'VACUUM FULL "shop"."Order ""Items""";',
      'SELECT 0, CASE WHEN EXISTS (SELECT 1 FROM "public"."entries") THEN 1 ELSE 0 END',
      'UNION ALL SELECT 1, CASE WHEN EXISTS (SELECT 1 FROM "shop"."Order ""Items""") THEN 1 ELSE 0 END;',
      '',
    ].join('\n'))
    expect(sqlScripts.join('')).not.toMatch(/CASCADE|TRUNCATE/)
    expect(commands.find(c => c.startsWith('docker exec -i'))).toBe(`docker exec -i -e PGPASSWORD=db ddev-${builderOf(project.id)}-db psql -U db -d db -v ON_ERROR_STOP=1 -qAt -F \t`)
  })

  it('finds a table the server stores under a lower-case name', async () => {
    const { project, dump } = projectWithBase()
    dbTables = { entries: ['id'] }
    emptyDumpTables(project, dump, ['Entries'])
    expect(await settled(project.id)).toMatchObject({ state: 'ready' })
    expect(sqlScripts[1]).toContain('TRUNCATE TABLE `entries`;')
  })

  it.each([
    ['still has rows after it was emptied', () => stillFilled.add('`entries`'), ['entries'], 'entries still has rows after it was emptied.'],
    ['is not in the database', () => {}, ['ghost'], 'ghost is not a table of the imported database.'],
  ] as const)('fails when a selected table %s, and keeps the dump and the base', async (_case, arrange, tables, error) => {
    const { project, dump } = projectWithBase()
    dbTables = { entries: ['id'] }
    arrange()
    emptyDumpTables(project, dump, [...tables])
    expect(await settled(project.id)).toEqual({ ...ready, replaceFailed: { error } })
    expect(getProject(project.id)!.dbDumpPath).toBe(project.dbDumpPath)
    expect(readdirSync(projectDumpDir(project.id))).toEqual(['site.sql.gz'])
    expect(readFileSync(dump.path)).toEqual(DUMP)
    expect(commands.some(c => c.startsWith('ddev export-db'))).toBe(false)
    expect(commands).not.toContain(`docker volume rm -f ${ready.volume}`)
    expect(commands.some(c => c.startsWith('ddev delete --omit-snapshot -y knecht-base-'))).toBe(true)
  })

  it('forgets why the attempt before it failed', async () => {
    const { project, dump } = projectWithBase()
    setProjectDbBase(project.id, { ...ready, replaceFailed: { error: 'boom' } })
    importGate = new Promise<void>(() => {})
    emptyDumpTables(getProject(project.id)!, dump, ['entries'])
    expect(getProject(project.id)!.dbBase).toMatchObject({ state: 'building', replacing: { prior: ready } })
    cancelDbBaseBuild(project.id)
    expect(await settled(project.id)).toEqual(ready)
  })

  it('imports the dump again when the volume of the base is gone', async () => {
    const { project, dump } = projectWithBase()
    missingVolumes.add(ready.volume)
    dbTables = { entries: ['id'] }
    emptyDumpTables(project, dump, ['entries'])
    expect(await settled(project.id)).toMatchObject({ state: 'ready' })
    expect(commands).toContain('ddev import-db')
    expect(commands.some(c => c.includes('--entrypoint cp'))).toBe(false)
    expect(sqlScripts[1]).toContain('TRUNCATE TABLE `entries`;')
  })

  it('puts the old base back when it is cancelled, and keeps the dump', async () => {
    const { project, dump } = projectWithBase()
    exportGate = new Promise<void>(() => {})
    dbTables = { entries: ['id'] }
    emptyDumpTables(project, dump, ['entries'])
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting' }))
    cancelDbBaseBuild(project.id)
    expect(await settled(project.id)).toEqual(ready)
    expect(getProject(project.id)!.dbDumpPath).toBe(project.dbDumpPath)
    expect(readFileSync(dump.path)).toEqual(DUMP)
  })

  it('puts the old base back after a restart of Knecht, and says why', async () => {
    const { project } = projectWithBase()
    setProjectDbBase(project.id, { state: 'building', builder: 'knecht-base-gone', step: 'emptying', emptying: 2, replacing: { prior: ready } })
    await failInterruptedDbBases()
    expect(getProject(project.id)!.dbBase).toEqual({ ...ready, replaceFailed: { error: 'Interrupted by a restart of Knecht' } })
    expect(getProject(project.id)!.dbDumpPath).toBe(project.dbDumpPath)
  })

  it('makes a booting session wait and hands it the new base', async () => {
    const { project, dump } = projectWithBase()
    dbTables = { entries: ['id'] }
    let open = () => {}
    exportGate = new Promise<void>(resolve => (open = resolve))
    emptyDumpTables(project, dump, ['entries'])
    const booting = sessionDbBase(project.id, checkout('name: site\n'), () => {})
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting' }))
    open()
    const base = await booting
    expect(base.volume).not.toBe(ready.volume)
    expect(base.volume).toBe((getProject(project.id)!.dbBase as { volume: string }).volume)
  })

  it('empties tables chosen during the first import in the database the dump goes into', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    const dump = { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }
    dbTables = { entries: ['id'] }
    let open = () => {}
    importGate = new Promise<void>(resolve => (open = resolve))
    startDbBaseBuild(project.id)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'importing' }))
    const builder = (getProject(project.id)!.dbBase as { builder: string }).builder
    emptyDumpTables(getProject(project.id)!, dump, ['entries'])
    expect(getProject(project.id)!.dbBase).toMatchObject({ state: 'building', builder, step: 'importing', emptying: 1, replacing: { prior: null } })
    open()
    expect(await settled(project.id)).toMatchObject({ state: 'ready', volume: `${builder}-mariadb` })
    expect(sqlScripts[1]).toContain('TRUNCATE TABLE `entries`;')
    expect(commands.filter(c => c === 'ddev import-db')).toHaveLength(1)
    expect(commands.filter(c => c === 'ddev start -y')).toHaveLength(1)
    expect(commands.some(c => c.startsWith('ddev delete'))).toBe(false)
    expect(commands.indexOf(`ddev export-db --file=${dump.path}.${builder}.exporting`)).toBeLessThan(commands.indexOf(`docker stop --time 3600 ddev-${builder}-db`))
    expect(getProject(project.id)!.dbDumpPath).toBe(dump.path)
    expect(readFileSync(dump.path, 'utf8')).toBe('dump')
  })

  it('empties tables chosen while the first import stops its database, in that database', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    const dump = { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }
    dbTables = { entries: ['id'] }
    let open = () => {}
    stopGate = new Promise<void>(resolve => (open = resolve))
    startDbBaseBuild(project.id)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'finishing' }))
    const builder = (getProject(project.id)!.dbBase as { builder: string }).builder
    emptyDumpTables(getProject(project.id)!, dump, ['entries'])
    open()
    expect(await settled(project.id)).toMatchObject({ state: 'ready', volume: `${builder}-mariadb` })
    expect(commands.filter(c => c === 'ddev import-db')).toHaveLength(1)
    expect(commands.filter(c => c === 'ddev start -y')).toHaveLength(2)
    expect(sqlScripts[1]).toContain('TRUNCATE TABLE `entries`;')
    expect(readFileSync(getProject(project.id)!.dbDumpPath!, 'utf8')).toBe('dump')
  })

  it('fails the first import when emptying the tables chosen during it fails', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    const dump = { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }
    dbTables = { entries: ['id'] }
    stillFilled.add('`entries`')
    let open = () => {}
    importGate = new Promise<void>(resolve => (open = resolve))
    startDbBaseBuild(project.id)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'importing' }))
    emptyDumpTables(getProject(project.id)!, dump, ['entries'])
    open()
    expect(await settled(project.id)).toEqual({ state: 'failed', error: 'entries still has rows after it was emptied.', replaceFailed: { error: 'entries still has rows after it was emptied.' } })
    await expect(sessionDbBase(project.id, checkout('name: site\n'), () => {})).rejects.toThrow('Dump import failed: entries still has rows after it was emptied.')
    expect(readFileSync(dump.path)).toEqual(DUMP)
    expect(commands.some(c => c.startsWith('ddev delete --omit-snapshot -y knecht-base-'))).toBe(true)
  })

  it('drops the dump when the first import is cancelled after tables were chosen', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    importGate = new Promise<void>(() => {})
    startDbBaseBuild(project.id, true)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'importing' }))
    emptyDumpTables(getProject(project.id)!, { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }, ['entries'])
    cancelDbBaseBuild(project.id)
    expect(getProject(project.id)!.dbBase).toBeNull()
    await vi.waitFor(() => expect(commands.some(c => c.startsWith('ddev delete'))).toBe(true))
    expect(commands.filter(c => c === 'ddev import-db')).toHaveLength(1)
    expect(getProject(project.id)!.dbDumpPath).toBeNull()
    expect(existsSync(join(projectDumpDir(project.id), 'site.sql.gz'))).toBe(false)
  })

  it('drops the dump when its first import is cancelled, so no dump stays without its import', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    importGate = new Promise<void>(() => {})
    startDbBaseBuild(project.id, true)
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'importing' }))
    cancelDbBaseBuild(project.id)
    expect(getProject(project.id)).toMatchObject({ dbBase: null, dbDumpPath: null })
    expect(existsSync(join(projectDumpDir(project.id), 'site.sql.gz'))).toBe(false)
  })

  it('puts back a failed emptying that left no base when its retry is cancelled, so no boot imports the rows', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    const dump = { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }
    const failed = { state: 'failed', error: 'boom', replaceFailed: { error: 'boom' } } as const
    setProjectDbBase(project.id, failed)
    importGate = new Promise<void>(() => {})
    emptyDumpTables(getProject(project.id)!, dump, ['entries'])
    expect(getProject(project.id)!.dbBase).toMatchObject({ state: 'building', replacing: { prior: failed } })
    cancelDbBaseBuild(project.id)
    expect(getProject(project.id)).toMatchObject({ dbBase: failed, dbDumpPath: project.dbDumpPath })
    const imports = commands.filter(c => c === 'ddev import-db').length
    await expect(sessionDbBase(project.id, checkout('name: site\n'), () => {})).rejects.toThrow('Dump import failed: boom')
    expect(commands.filter(c => c === 'ddev import-db')).toHaveLength(imports)
    expect(getProject(project.id)!.dbBase).toEqual(failed)
  })

  it('refuses boots after an emptying fails without a base, even if a failed session copy came first', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    const dump = { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }
    setProjectDbBase(project.id, { state: 'failed', error: 'old', interrupted: true, replaceFailed: { sessionId: 99, error: 'old' } })
    dbTables = { entries: ['id'] }
    stillFilled.add('`entries`')
    emptyDumpTables(getProject(project.id)!, dump, ['entries'])
    const error = 'entries still has rows after it was emptied.'
    expect(await settled(project.id)).toEqual({ state: 'failed', error, replaceFailed: { error } })
  })

  it('reports the new error when the retry of a failed emptying that left no base fails too', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    const dump = { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }
    setProjectDbBase(project.id, { state: 'failed', error: 'boom', replaceFailed: { error: 'boom' } })
    dbTables = { entries: ['id'] }
    stillFilled.add('`entries`')
    emptyDumpTables(getProject(project.id)!, dump, ['entries'])
    const error = 'entries still has rows after it was emptied.'
    expect(await settled(project.id)).toEqual({ state: 'failed', error, replaceFailed: { error } })
  })

  it('leaves a new upload of the same name alone when another build replaced it', async () => {
    const { project, dump } = projectWithBase()
    dbTables = { entries: ['id'] }
    let open = () => {}
    exportGate = new Promise<void>(resolve => (open = resolve))
    emptyDumpTables(project, dump, ['entries'])
    await vi.waitFor(() => expect(getProject(project.id)!.dbBase).toMatchObject({ step: 'exporting' }))
    writeFileSync(dump.path, 'new upload')
    setProjectDbBase(project.id, { state: 'building', builder: 'knecht-base-newer', step: 'starting' })
    open()
    await vi.waitFor(() => expect(commands.some(c => c.startsWith('ddev export-db'))).toBe(true))
    await vi.waitFor(() => expect(readdirSync(projectDumpDir(project.id)).filter(f => f.endsWith('.exporting'))).toEqual([]))
    expect(readFileSync(dump.path, 'utf8')).toBe('new upload')
  })

  it('keeps the dump when a retried import is cancelled', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    importGate = new Promise<void>(() => {})
    startDbBaseBuild(project.id)
    cancelDbBaseBuild(project.id)
    expect(getProject(project.id)).toMatchObject({ dbBase: null, dbDumpPath: project.dbDumpPath })
    expect(existsSync(join(projectDumpDir(project.id), 'site.sql.gz'))).toBe(true)
  })

  it('keeps the dump when emptying a dump without a base is cancelled', async () => {
    const project = projectWithDump('site.sql.gz', DUMP)
    const dump = { path: join(projectDumpDir(project.id), 'site.sql.gz'), name: 'site.sql.gz' }
    importGate = new Promise<void>(() => {})
    emptyDumpTables(project, dump, ['entries'])
    expect(getProject(project.id)!.dbBase).toMatchObject({ state: 'building', replacing: { prior: null } })
    cancelDbBaseBuild(project.id)
    expect(getProject(project.id)).toMatchObject({ dbBase: null, dbDumpPath: project.dbDumpPath })
    expect(readFileSync(dump.path)).toEqual(DUMP)
  })

  it('is refused while the base builds, and so is the copy of a session database meanwhile', async () => {
    const { project, dump } = projectWithBase()
    exportGate = new Promise<void>(() => {})
    emptyDumpTables(project, dump, ['entries'])
    expect(() => emptyDumpTables(getProject(project.id)!, dump, ['entries'])).toThrow('The base database is already building.')
    const session = makeSession(project, { tier: 'preview', envState: 'stopped' })
    expect(() => replaceDbBaseWithSession(session.id)).toThrow('The project is importing a dump.')
    cancelDbBaseBuild(project.id)
    await settled(project.id)
  })
})

describe('waitForDbBaseBuild', () => {
  it('returns once the running build has settled', async () => {
    const project = projectWithDump()
    startDbBaseBuild(project.id)
    await waitForDbBaseBuild(project.id)
    expect(getProject(project.id)!.dbBase!.state).toBe('ready')
  })
  it('stops waiting when the boot is cancelled', async () => {
    const project = projectWithDump()
    startDbBaseBuild(project.id)
    const cancel = new AbortController()
    cancel.abort()
    await expect(waitForDbBaseBuild(project.id, cancel.signal)).rejects.toThrow('Cancelled')
    await settled(project.id)
  })
})
