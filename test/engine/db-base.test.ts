import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { Writable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import AdmZip from 'adm-zip'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeProject } from '../helpers/db'

const commands: string[] = []
const failing = new Set<string>()
const missingVolumes = new Set<string>()
const builderMysqlDir: Record<string, string>[] = []
let importGate: Promise<void> | null = null
const imported: string[] = []
async function run(file: string, args: string[], options?: { cwd?: string, cancelSignal?: AbortSignal }) {
  const line = [file, ...args].join(' ')
  commands.push(line)
  const packed = args.indexOf('-czf')
  if (packed >= 0) {
    const toMount = args.find(a => a.endsWith(':/to'))!.slice(0, -':/to'.length)
    writeFileSync(join(toMount, basename(args[packed + 1]!)), '')
  }
  if (args[0] === 'import-db' && importGate) {
    await Promise.race([importGate, new Promise((_, reject) => options?.cancelSignal?.addEventListener('abort', () => reject(new Error('cancelled'))))])
  }
  if (line === 'ddev start -y' && options?.cwd) {
    const dir = join(options.cwd, '.ddev', 'mysql')
    builderMysqlDir.push(Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name), 'utf8')])))
  }
  if (failing.has(line) || (args[0] === 'volume' && args[1] === 'inspect' && missingVolumes.has(args[2]!))) {
    throw Object.assign(new Error(`${line} failed`), { stderr: 'Error: boom: the import broke\nUsage:\n  ddev import-db [project] [flags]\n\nGlobal Flags:\n      --skip-hooks    If true, any hook normally run by the command will be skipped.' })
  }
  return { stdout: '' }
}
vi.mock('execa', () => ({
  execa: (file: string, args: string[], options?: { cwd?: string, cancelSignal?: AbortSignal }) => Object.assign(run(file, args, options), {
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

const { archiveDbVolume, cloneDbBase, failInterruptedDbBases, restoreDbVolume, sessionDbBase, startDbBaseBuild, waitForDbBaseBuild, dropDbBase } = await import('#server/daemon/db-base')
const { stepTimeout } = await import('#server/daemon/step-timeout')
const { deleteProjectCascade, getProject, setProjectDbBase } = await import('#server/stores/projects')
const { projectDumpDir } = await import('#server/utils/storage')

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
  importGate = null
  imported.length = 0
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
    await expect(sessionDbBase(project.id, dir, () => {})).rejects.toThrow('The project of this session no longer exists.')
    expect(commands).not.toContain('ddev start -y')
  })

  it('refuses a session that pins another database version', async () => {
    const project = projectWithDump()
    setProjectDbBase(project.id, ready)
    const pinned = checkout('name: site\ndatabase:\n  type: mariadb\n  version: "10.11"\n')
    await expect(sessionDbBase(project.id, pinned, () => {})).rejects.toThrow('was imported into mariadb:11.8, but this branch uses mariadb:10.11')
    expect(getProject(project.id)!.dbBase).toEqual(ready)
  })

  it('fails with the error of a failed import instead of importing again', async () => {
    const project = projectWithDump()
    setProjectDbBase(project.id, { state: 'failed', error: 'ERROR 1064 (42000) at line 3: You have an error in your SQL syntax' })
    await expect(sessionDbBase(project.id, site(), () => {})).rejects.toThrow('The import of the project\'s database dump failed: ERROR 1064 (42000) at line 3')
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
    expect(log.join('')).toContain('Importing the project\'s database dump first')
  })

  it('fails with the error of the import it started', async () => {
    const project = projectWithDump()
    failing.add('ddev import-db')
    await expect(sessionDbBase(project.id, site(), () => {})).rejects.toThrow('The import of the project\'s database dump failed: boom: the import broke')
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
    expect(await settled(project.id)).toEqual({ state: 'failed', error: 'The zip file holds no .sql dump.' })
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
    expect(await settled(project.id)).toEqual({ state: 'failed', error: 'This file is not a plain SQL dump. Upload a plain SQL dump as .sql, .sql.gz or .zip.' })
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
