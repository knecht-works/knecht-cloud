import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { execa } from 'execa'
import { stringify } from 'yaml'
import { openPromise as openZip } from 'yauzl'
import type { DbBase, DbBaseReplacement, Project } from '#server/db/schema'
import { projectDetectedEnv, resolveEnv } from '#shared/utils/env-spec'
import { gitProvider } from '#server/git'
import { advanceProjectDbBase, getProject, listBuildingDbBases, setProjectDbBase } from '#server/stores/projects'
import { getSessionRow } from '#server/stores/sessions'
import { ddevErrorLine } from '#server/utils/ddev-error'
import { dumpFormat, dumpRejection, zipSqlEntry } from '#server/utils/dump'
import { dataDir, partialArchive, projectDumpDir, sessionArchiveDir, sessionSandboxName } from '#server/utils/storage'
import { freeHostPorts, readDdevConfig } from '#server/daemon/ddev'
import { DDEV_ENV, ddevDefaultDatabase, ddevWebImage } from '#server/daemon/sandbox'
import { inMailbox } from '#server/daemon/session-env'
import { untimed } from '#server/daemon/step-timeout'

export const DB_BASE_PREFIX = 'knecht-base-'

const BUILD_DB_MEM_LIMIT = '3g'

// Only the build runs like this: a crash mid-import just fails the build.
// `loose-` keeps a server that lacks an option from refusing to start. Loads after
// the repo's own files: none of these change the data files a session reads.
const IMPORT_TUNING = `[mysqld]
loose-innodb-buffer-pool-size = 1G
loose-innodb-log-file-size = 1G
loose-innodb-flush-log-at-trx-commit = 0
loose-innodb-doublewrite = OFF
loose-skip-log-bin
performance_schema = OFF
`

export interface ReadyDbBase {
  volume: string
  database: string
}

const running = new Map<string, Promise<void>>()
const cancels = new Map<string, AbortController>()

export function dbBaseBuilding(volume: string): boolean {
  return [...running.keys()].some(builder => volume.includes(builder))
}

export async function waitForDbBaseBuild(projectId: number, signal?: AbortSignal): Promise<void> {
  const base = getProject(projectId)?.dbBase
  const build = base?.state === 'building' ? running.get(base.builder) : undefined
  if (!build) return
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(new Error('Cancelled'))
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort, { once: true })
    void build.then(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    })
  })
}

type DbVolumeKind = 'mariadb' | 'postgres'
const DB_VOLUME_KINDS: DbVolumeKind[] = ['mariadb', 'postgres']

function volumeKind(database: string): DbVolumeKind {
  return database.startsWith('postgres:') ? 'postgres' : 'mariadb'
}

function dbVolume(ddevName: string, database: string): string {
  return `${ddevName}-${volumeKind(database)}`
}

// As ddev reads it: without a type it runs its default, whatever version is named, and a type
// without a version is a config it refuses to start.
async function databaseKey(type: string | null, version: string | null): Promise<string | null> {
  if (!type) return ddevDefaultDatabase()
  return version ? `${type}:${version}` : null
}

async function projectDatabase(project: Project): Promise<string | null> {
  const env = resolveEnv(projectDetectedEnv(project.ddevEnv), project)
  if (!env.hasDb.value) return null
  if (env.source === 'generated') return env.database.value
  return databaseKey(project.ddevEnv?.dbType ?? null, project.ddevEnv?.dbVersion ?? null)
}

// Without ddev's default, which is never PostgreSQL: an upload is checked where ddev may not have started yet.
export function projectUsesPostgres(project: Project): boolean {
  const env = resolveEnv(projectDetectedEnv(project.ddevEnv), project)
  const type = env.source === 'generated' ? env.database.value : project.ddevEnv?.dbType
  return !!type?.startsWith('postgres')
}

export async function sessionDatabase(checkoutDir: string): Promise<string | null> {
  const cfg = readDdevConfig(checkoutDir)
  if (!cfg?.hasDb) return null
  return databaseKey(cfg.dbType, cfg.dbVersion)
}

function volumeExists(volume: string): Promise<boolean> {
  return execa('docker', ['volume', 'inspect', volume]).then(() => true, () => false)
}

// The only way a session gets the project's data. A base that is missing without a failed import
// behind it is built again, and the boot waits for it.
export async function sessionDbBase(projectId: number, checkoutDir: string, log: (text: string) => void, signal?: AbortSignal): Promise<ReadyDbBase> {
  const database = await sessionDatabase(checkoutDir)
  let waited = false
  while (true) {
    const project = getProject(projectId)
    // Without its row an import never shows as started, and this loop would start one after the other.
    if (!project) throw new Error('The project no longer exists.')
    const base = project.dbBase
    if (base?.state === 'building' && running.has(base.builder)) {
      log(`\n▶ Waiting for the dump import\n`)
      await untimed(() => waitForDbBaseBuild(projectId, signal))
      waited = true
      continue
    }
    if (base?.state === 'ready') {
      if (base.database === database) {
        if (await volumeExists(base.volume)) return { volume: base.volume, database: base.database }
      }
      // ddev refuses to start on a volume of another database type or version. A base the project itself
      // has moved on from is built again; a branch with a database of its own cannot start.
      else if (waited || await projectDatabase(project) !== database) {
        throw new Error(`This branch uses ${database ?? 'no database'}, but the dump was imported into ${base.database}.`)
      }
      // Another boot may have started the rebuild during the lookup.
      const current = getProject(projectId)?.dbBase
      if (current?.state !== 'ready' || current.volume !== base.volume) continue
    }
    if (base?.state === 'failed' && !(base.interrupted && !waited)) throw new Error(`Dump import failed: ${base.error}`)
    if (waited) throw new Error('The dump import did not finish. Restart it in the project settings.')
    log(`\n▶ Importing the dump first\n`)
    startDbBaseBuild(projectId)
  }
}

// ddev takes a db volume that already exists as is. The label is the one ddev gives its own.
async function freshDbVolume(ddevName: string, kind: DbVolumeKind): Promise<string> {
  const volume = `${ddevName}-${kind}`
  await execa('docker', ['volume', 'rm', '-f', volume])
  await execa('docker', ['volume', 'create', '--label', `com.docker.compose.project=ddev-${ddevName}`, volume])
  return volume
}

async function runAsRoot(entrypoint: string, mounts: string[], args: string[]): Promise<string> {
  const { stdout } = await execa('docker', [
    'run', '--rm', '--user', '0:0', '--entrypoint', entrypoint,
    ...mounts.flatMap(m => ['-v', m]),
    await ddevWebImage(), ...args,
  ])
  return stdout
}

function copyVolume(from: string, to: string): Promise<string> {
  return runAsRoot('cp', [`${from}:/from:ro`, `${to}:/to`], ['-a', '--reflink=auto', '/from/.', '/to/'])
}

function unpackVolume(archive: string, volume: string): Promise<string> {
  return runAsRoot('tar', [`${dirname(archive)}:/from:ro`, `${volume}:/to`], ['-xzf', `/from/${basename(archive)}`, '-C', '/to'])
}

export async function cloneDbBase(sessionId: number, base: ReadyDbBase): Promise<void> {
  await copyVolume(base.volume, await freshDbVolume(sessionSandboxName(sessionId), volumeKind(base.database)))
}

function dbArchiveName(kind: DbVolumeKind): string {
  return `db-${kind}.tar.gz`
}

function archivedKind(archive: string): DbVolumeKind | undefined {
  return DB_VOLUME_KINDS.find(kind => basename(archive) === dbArchiveName(kind))
}

export function archivedDbVolume(archiveDir: string): string | null {
  const file = DB_VOLUME_KINDS.map(kind => join(archiveDir, dbArchiveName(kind))).find(existsSync)
  return file ?? null
}

// The stopped volume as files: a restore unpacks it instead of replaying SQL.
export async function archiveDbVolume(sessionId: number, archiveDir: string): Promise<void> {
  for (const kind of DB_VOLUME_KINDS) {
    const volume = `${sessionSandboxName(sessionId)}-${kind}`
    if (!await volumeExists(volume)) continue
    const file = dbArchiveName(kind)
    const partial = partialArchive(archiveDir, file)
    await runAsRoot('tar', [`${volume}:/from:ro`, `${archiveDir}:/to`], ['-czf', `/to/${basename(partial)}`, '-C', '/from', '.'])
    renameSync(partial, join(archiveDir, file))
    return
  }
}

export async function restoreDbVolume(sessionId: number, archive: string): Promise<void> {
  const kind = archivedKind(archive)
  if (!kind) throw new Error(`Not a database volume archive: ${archive}`)
  await unpackVolume(archive, await freshDbVolume(sessionSandboxName(sessionId), kind))
}

export function startDbBaseBuild(projectId: number): Project | undefined {
  const prior = getProject(projectId)?.dbBase
  const builder = `${DB_BASE_PREFIX}${projectId}-${Date.now().toString(36)}`
  const project = setProjectDbBase(projectId, { state: 'building', builder, step: 'starting' })
  retire(prior)
  running.set(builder, buildDbBase(projectId, builder))
  return project
}

export function dropDbBase(projectId: number): void {
  const prior = getProject(projectId)?.dbBase
  setProjectDbBase(projectId, null)
  retire(prior)
}

// A cancelled replacement puts the old base back; an import has none to go back to.
export function cancelDbBaseBuild(projectId: number): void {
  const base = getProject(projectId)?.dbBase
  if (base?.state === 'building' && base.replacing) cancels.get(base.builder)?.abort()
  else dropDbBase(projectId)
}

function retire(prior: DbBase | null | undefined): void {
  if (prior?.state === 'ready') void removeVolumes([prior.volume])
  if (prior?.state === 'building') cancels.get(prior.builder)?.abort()
}

// Until the copy is exported, the project keeps the base and the dump it had: a session that boots meanwhile waits,
// and a failure puts the old base back.
export function replaceDbBaseWithSession(sessionId: number, log: (text: string) => void = () => {}, signal?: AbortSignal): Promise<void> {
  const session = getSessionRow(sessionId)
  const project = session && getProject(session.projectId)
  if (!project) throw new Error('Session or project not found')
  const prior = project.dbBase
  if (prior?.state === 'building') throw new Error(`${prior.replacing ? 'The database of a session is already being copied' : 'The project is importing a dump'}. Try again once that is done.`)
  const builder = `${DB_BASE_PREFIX}${project.id}-${Date.now().toString(36)}`
  const replacing = { sessionId, prior }
  setProjectDbBase(project.id, { state: 'building', builder, step: 'copying', replacing })
  const build = buildDbBaseFromSession(project, builder, replacing, log)
  signal?.addEventListener('abort', () => cancels.get(builder)?.abort(), { once: true })
  running.set(builder, build.catch(() => {}))
  return build
}

// Without a base to go back to, the failure is the state. As an interrupted one it lets a boot import the project's dump as before.
function replacementFailed({ sessionId, prior }: DbBaseReplacement, error: string): DbBase {
  return { ...(prior ?? { state: 'failed', error, interrupted: true }), replaceFailed: { sessionId, error } }
}

async function buildDbBaseFromSession(project: Project, builder: string, replacing: DbBaseReplacement, log: (text: string) => void): Promise<void> {
  const { sessionId, prior } = replacing
  const cancel = new AbortController()
  cancels.set(builder, cancel)
  const dir = join(dataDir(), 'db-bases', builder)
  const ddev = (args: string[]) => execa('ddev', args, { cwd: dir, env: DDEV_ENV, cancelSignal: cancel.signal })
  const dump = join(projectDumpDir(project.id), `session-${sessionId}-${builder.split('-').pop()}.sql.gz`)
  const exporting = `${dump}.exporting`
  let volume: string | undefined
  try {
    log(`\n▶ Copying the database of the session\n`)
    volume = await copySessionDbVolume(sessionId, builder)
    cancel.signal.throwIfAborted()
    const database = await volumeDatabase(volume)
    const repoConfig = database.startsWith('postgres:') ? {} : await gitProvider(project).readDir(project, '.ddev/mysql', project.defaultBranch)
    await writeBuilderConfig(dir, builder, database, repoConfig)
    advanceProjectDbBase(project.id, builder, { state: 'building', builder, step: 'exporting', replacing })
    log(`\n▶ Exporting it as the project's dump (${database})\n`)
    await ddev(['start', '-y'])
    await ddev(['export-db', `--file=${exporting}`])
    await execa('docker', ['stop', '--time', '3600', `ddev-${builder}-db`])
    await ddev(['stop', '--unlist', builder])
    renameSync(exporting, dump)
    const ready: DbBase = { state: 'ready', volume, database, builtAt: new Date().toISOString() }
    if (!advanceProjectDbBase(project.id, builder, ready, { path: dump, sessionId })) throw new Error('Another import replaced this one.')
    if (prior?.state === 'ready') void removeVolumes([prior.volume])
  }
  catch (e) {
    await execa('ddev', ['delete', '--omit-snapshot', '-y', builder], { cwd: dir, env: DDEV_ENV }).catch(() => {})
    if (volume) await removeVolumes([volume])
    rmSync(exporting, { force: true })
    rmSync(dump, { force: true })
    if (cancel.signal.aborted) {
      advanceProjectDbBase(project.id, builder, prior && { ...prior, replaceFailed: undefined })
      throw new Error('Cancelled', { cause: e })
    }
    const error = failureLine(e)
    advanceProjectDbBase(project.id, builder, replacementFailed(replacing, error))
    throw new Error(error, { cause: e })
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
    await removeVolumes([`ddev-${builder}-snapshots`])
    running.delete(builder)
    cancels.delete(builder)
  }
}

// The files are only whole while the database is down, so a running one pauses for the copy.
function copySessionDbVolume(sessionId: number, builder: string): Promise<string> {
  return inMailbox(sessionId, null, async () => {
    const archive = getSessionRow(sessionId)?.envState === 'archived' ? archivedDbVolume(sessionArchiveDir(sessionId)) : null
    if (archive) {
      const volume = await freshDbVolume(builder, archivedKind(archive)!)
      await unpackVolume(archive, volume)
      return volume
    }
    const name = sessionSandboxName(sessionId)
    const kind = (await Promise.all(DB_VOLUME_KINDS.map(async k => await volumeExists(`${name}-${k}`) ? k : null))).find(k => !!k)
    if (!kind) throw new Error('This session has no database.')
    const volume = await freshDbVolume(builder, kind)
    const db = `ddev-${name}-db`
    const up = await execa('docker', ['inspect', '-f', '{{.State.Running}}', db]).then(r => r.stdout.trim() === 'true', () => false)
    if (up) await execa('docker', ['stop', '--time', '3600', db])
    try {
      await copyVolume(`${name}-${kind}`, volume)
    }
    finally {
      if (up) await startDbContainer(db)
    }
    return volume
  })
}

// Back to accepting connections before the session's next command runs against it.
async function startDbContainer(container: string): Promise<void> {
  await execa('docker', ['start', container])
  for (let waited = 0; waited < 120; waited++) {
    const { stdout } = await execa('docker', ['inspect', '-f', '{{.State.Health.Status}}', container])
    if (stdout.trim() === 'healthy') return
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
}

// ddev's own record in the volume: the session's branch may pin another database than the project.
async function volumeDatabase(volume: string): Promise<string> {
  const record = await runAsRoot('sh', [`${volume}:/db:ro`], ['-c', 'cat /db/db_mariadb_version.txt 2>/dev/null || echo "postgres_$(cat "$(find /db -maxdepth 3 -name PG_VERSION | head -1)")"'])
  const [type, version] = record.trim().split('_')
  if (!type || !version) throw new Error('The database volume does not say which database it holds.')
  return `${type}:${version}`
}

// Streamed straight into the import: ddev would first copy the whole dump next to the project.
// Dumps made with --no-autocommit (Craft's backups) load each table in one transaction, and InnoDB holds a
// FULLTEXT table's pending inserts in memory until the commit: gigabytes for a large searchindex.
// The builder already skips the per-commit flush that option saves, so committing per statement costs nothing.
const AUTOCOMMIT_OFF = ['\nSET @OLD_AUTOCOMMIT=@@AUTOCOMMIT, @@AUTOCOMMIT=0;', '\nset autocommit=0;'].map(s => Buffer.from(s))

function autocommitOn(): Transform {
  const keep = Math.max(...AUTOCOMMIT_OFF.map(p => p.length)) - 1
  let carry = Buffer.alloc(0)
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const buf = Buffer.concat([carry, chunk])
      for (const p of AUTOCOMMIT_OFF) {
        for (let i = buf.indexOf(p); i !== -1; i = buf.indexOf(p, i + p.length)) buf[i + p.length - 2] = 0x31
      }
      carry = buf.subarray(Math.max(0, buf.length - keep))
      done(null, buf.subarray(0, buf.length - carry.length))
    },
    flush(done) {
      done(null, carry)
    },
  })
}

async function dumpStreams(file: string, onPercent: (percent: number) => void): Promise<[Readable, ...Transform[]]> {
  const format = await dumpFormat(file)
  if (format === 'zip') {
    const zip = await openZip(file, { lazyEntries: true })
    const entry = await zipSqlEntry(zip)
    const stream = await zip.openReadStreamPromise(entry)
    zip.close()
    return [stream, progress(entry.uncompressedSize, onPercent), autocommitOn()]
  }
  return [createReadStream(file), progress(statSync(file).size, onPercent), ...(format === 'gzip' ? [createGunzip()] : []), autocommitOn()]
}

function progress(total: number, onPercent: (percent: number) => void): Transform {
  let read = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      read += chunk.length
      onPercent(Math.floor(read / total * 100))
      done(null, chunk)
    },
  })
}

async function buildDbBase(projectId: number, builder: string): Promise<void> {
  const cancel = new AbortController()
  cancels.set(builder, cancel)
  const dir = join(dataDir(), 'db-bases', builder)
  const ddev = (args: string[]) => execa('ddev', args, { cwd: dir, env: DDEV_ENV, cancelSignal: cancel.signal })
  let importingSince: string | undefined
  let percent: number | undefined
  const report = (step: 'importing' | 'finishing', next = percent) => {
    if (step === 'importing' && importingSince && next === percent) return
    percent = next
    importingSince ??= new Date().toISOString()
    advanceProjectDbBase(projectId, builder, { state: 'building', builder, step, importingSince, percent })
  }
  let result: DbBase
  try {
    const project = getProject(projectId)
    const dump = project?.dbDumpPath && join(projectDumpDir(projectId), basename(project.dbDumpPath))
    const database = project && await projectDatabase(project)
    if (!dump || !database) throw new Error('The project has no dump or no database type to build a base from')
    if (!existsSync(dump)) throw new Error('The dump file is gone from the server. Upload it again.')
    const rejected = await dumpRejection(dump, database.startsWith('postgres:'))
    if (rejected) throw new Error(rejected)
    // Settings like lower_case_table_names are fixed into the data files, so the base must be built under the repo's own.
    const repoConfig = database.startsWith('postgres:') ? {} : await gitProvider(project).readDir(project, '.ddev/mysql', project.defaultBranch)
    await writeBuilderConfig(dir, builder, database, repoConfig)
    await ddev(['start', '-y'])
    report('importing')
    const source = await dumpStreams(dump, read => report('importing', read))
    const importing = ddev(['import-db'])
    // A dump that breaks off mid-stream may still import cleanly, or fail on the cut statement: its own error is the real one.
    // EPIPE only means the import quit first.
    const [fed, imported] = await Promise.allSettled([pipeline([...source, importing.stdin!]), importing])
    if (fed.status === 'rejected' && (fed.reason as NodeJS.ErrnoException).code !== 'EPIPE') throw fed.reason
    if (imported.status === 'rejected') throw imported.reason
    report('finishing')
    if (!database.startsWith('postgres:')) await analyzeTables(builder)
    // ddev stop gives the db 10s, too short to flush a large buffer pool: every clone would then start in crash recovery.
    await execa('docker', ['stop', '--time', '3600', `ddev-${builder}-db`])
    await ddev(['stop', '--unlist', builder])
    result = { state: 'ready', volume: dbVolume(builder, database), database, builtAt: new Date().toISOString() }
  }
  catch (e) {
    await execa('ddev', ['delete', '--omit-snapshot', '-y', builder], { cwd: dir, env: DDEV_ENV }).catch(() => {})
    result = { state: 'failed', error: failureLine(e) }
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
    await removeVolumes([`ddev-${builder}-snapshots`])
    running.delete(builder)
    cancels.delete(builder)
  }
  if (!advanceProjectDbBase(projectId, builder, result) && result.state === 'ready') await removeVolumes([result.volume])
}

// InnoDB recomputes its statistics in the background after a bulk import. Stopped before
// that, every clone inherits stale ones and joins on indexed columns by full scan.
async function analyzeTables(builder: string): Promise<void> {
  await execa('docker', [
    'exec', `ddev-${builder}-db`, 'sh', '-c',
    'exec "$(command -v mariadb-check || command -v mysqlcheck)" -udb -pdb --analyze db',
  ])
}

async function writeBuilderConfig(dir: string, builder: string, database: string, repoConfig: Record<string, string>): Promise<void> {
  const [type, version] = database.split(':')
  const [dbPort, webserverPort, httpsPort, mailpitPort] = await freeHostPorts(4)
  mkdirSync(join(dir, '.ddev'), { recursive: true })
  writeFileSync(join(dir, '.ddev', 'config.yaml'), stringify({
    name: builder,
    type: 'php',
    docroot: '',
    webserver_type: 'generic',
    database: { type, version },
    disable_settings_management: true,
    host_db_port: String(dbPort),
    host_webserver_port: String(webserverPort),
    host_https_port: String(httpsPort),
    host_mailpit_port: String(mailpitPort),
  }))
  writeFileSync(join(dir, '.ddev', 'docker-compose.knecht-build.yaml'), stringify({
    services: { db: { mem_limit: BUILD_DB_MEM_LIMIT } },
  }))
  if (type !== 'postgres') {
    mkdirSync(join(dir, '.ddev', 'mysql'))
    for (const [name, text] of Object.entries(repoConfig)) {
      if (name.endsWith('.cnf')) writeFileSync(join(dir, '.ddev', 'mysql', name), text)
    }
    writeFileSync(join(dir, '.ddev', 'mysql', 'zzz-knecht-import.cnf'), IMPORT_TUNING)
  }
}

function failureLine(e: unknown): string {
  const err = e as { stderr?: unknown, message?: string }
  const stderr = typeof err.stderr === 'string' ? ddevErrorLine(err.stderr) : ''
  return stderr || err.message || String(e)
}

async function removeVolumes(volumes: string[]): Promise<void> {
  await execa('docker', ['volume', 'rm', '-f', ...volumes]).catch(() => {})
}

// A build is never running at startup: its ddev project and volumes are leftovers.
export async function failInterruptedDbBases(): Promise<void> {
  const error = 'Interrupted by a restart of Knecht'
  for (const { id, builder, replacing } of listBuildingDbBases()) {
    if (running.has(builder)) continue
    await execa('ddev', ['delete', '--omit-snapshot', '-y', builder], { env: DDEV_ENV }).catch(() => {})
    rmSync(join(dataDir(), 'db-bases', builder), { recursive: true, force: true })
    advanceProjectDbBase(id, builder, replacing ? replacementFailed(replacing, error) : { state: 'failed', error, interrupted: true })
  }
}
