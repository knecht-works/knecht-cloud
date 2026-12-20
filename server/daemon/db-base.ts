import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { execa } from 'execa'
import { stringify } from 'yaml'
import { openPromise as openZip } from 'yauzl'
import type { DbBase, DbBaseReplacement, Project, SettledDbBase } from '#server/db/schema'
import { projectDetectedEnv, resolveEnv } from '#shared/utils/env-spec'
import { gitProvider } from '#server/git'
import { advanceProjectDbBase, getProject, listBuildingDbBases, setProjectDbBase, setProjectDump } from '#server/stores/projects'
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
const emptyJobs = new Map<string, EmptyJob>()
const firstImports = new Set<string>()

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

/** `firstImport`: the build of a dump just uploaded, which a cancel removes along with it. */
export function startDbBaseBuild(projectId: number, firstImport = false): Project | undefined {
  const prior = getProject(projectId)?.dbBase
  const builder = `${DB_BASE_PREFIX}${projectId}-${Date.now().toString(36)}`
  const project = setProjectDbBase(projectId, { state: 'building', builder, step: 'starting' })
  if (firstImport) firstImports.add(builder)
  retire(prior)
  running.set(builder, buildDbBase(projectId, builder))
  return project
}

export function dropDbBase(projectId: number): void {
  const prior = getProject(projectId)?.dbBase
  setProjectDbBase(projectId, null)
  retire(prior)
}

// A cancelled replacement puts the old base back right away, while the build still tears down its ddev
// project. Cancelling the first import of a dump drops the dump as well: no dump is kept without its import.
export function cancelDbBaseBuild(projectId: number): void {
  const project = getProject(projectId)
  const base = project?.dbBase
  if (base?.state === 'building' && firstImports.has(base.builder)) {
    dropDbBase(projectId)
    if (project?.dbDumpPath) {
      rmSync(join(projectDumpDir(projectId), basename(project.dbDumpPath)), { force: true })
      setProjectDump(projectId, null)
    }
    return
  }
  if (base?.state === 'building' && base.replacing) {
    cancels.get(base.builder)?.abort()
    advanceProjectDbBase(projectId, base.builder, restored(base.replacing.prior))
    return
  }
  dropDbBase(projectId)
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
  if (prior?.state === 'building') throw new Error(`${prior.replacing?.sessionId !== undefined ? 'The database of a session is already being copied' : 'The project is importing a dump'}. Try again once that is done.`)
  const builder = `${DB_BASE_PREFIX}${project.id}-${Date.now().toString(36)}`
  const replacing = { sessionId, prior }
  setProjectDbBase(project.id, { state: 'building', builder, step: 'copying', replacing })
  const build = buildDbBaseFromSession(project, builder, replacing, log)
  signal?.addEventListener('abort', () => cancels.get(builder)?.abort(), { once: true })
  running.set(builder, build.catch(() => {}))
  return build
}

// Without a base to go back to, the failure is the state. After a failed session copy it is an interrupted one, so a
// boot imports the project's dump as before. After a failed emptying it is not: a boot must not import the rows the
// user chose to remove.
function replacementFailed({ sessionId, prior }: DbBaseReplacement, error: string): DbBase {
  // A failure that refused boots keeps refusing them: only a copy that started from none, or from another failed copy, lets a boot import the dump.
  const interrupted = sessionId !== undefined && (!prior || (prior.state === 'failed' && !!prior.interrupted))
  const base = !prior || failureOnly(prior) ? { state: 'failed' as const, error, ...(interrupted && { interrupted: true as const }) } : prior
  return { ...base, replaceFailed: { sessionId, error } }
}

// A failed replacement that left no base: the failure is all there is.
function failureOnly(base: SettledDbBase): boolean {
  return base.state === 'failed' && !!base.replaceFailed
}

// A cancel puts back the base the replacement started from. A failure-only one comes back whole, so a boot still
// refuses it instead of importing the rows an emptying was meant to remove.
function restored(prior: SettledDbBase | null): SettledDbBase | null {
  return prior && (failureOnly(prior) ? prior : { ...prior, replaceFailed: undefined })
}

async function buildDbBaseFromSession(project: Project, builder: string, replacing: DbBaseReplacement & { sessionId: number }, log: (text: string) => void): Promise<void> {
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
      advanceProjectDbBase(project.id, builder, restored(prior))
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

type BuildStep = 'copying' | 'importing' | 'emptying' | 'exporting' | 'finishing'

function buildProgress(projectId: number, builder: string) {
  let importingSince: string | undefined
  let percent: number | undefined
  return (step: BuildStep, next = percent) => {
    if (step === 'importing' && importingSince && next === percent) return
    percent = next
    importingSince ??= new Date().toISOString()
    const job = emptyJobs.get(builder)
    advanceProjectDbBase(projectId, builder, { state: 'building', builder, step, importingSince, percent, ...(job && { replacing: job.replacing, emptying: job.tables.length }) })
  }
}

interface Builder {
  name: string
  dir: string
  ddev: (args: string[]) => ReturnType<typeof execa>
}

async function startBuilder(project: Project, database: string, builder: Builder): Promise<void> {
  // Settings like lower_case_table_names are fixed into the data files, so the base must be built under the repo's own.
  const repoConfig = database.startsWith('postgres:') ? {} : await gitProvider(project).readDir(project, '.ddev/mysql', project.defaultBranch)
  await writeBuilderConfig(builder.dir, builder.name, database, repoConfig)
  await builder.ddev(['start', '-y'])
}

// ddev stop gives the db 10s, too short to flush a large buffer pool: every clone would then start in crash recovery.
async function stopBuilder(builder: Builder): Promise<void> {
  await execa('docker', ['stop', '--time', '3600', `ddev-${builder.name}-db`])
  await builder.ddev(['stop', '--unlist', builder.name])
}

async function importIntoBuilder(project: Project, database: string, dump: string, builder: Builder, report: (step: BuildStep, percent?: number) => void): Promise<void> {
  if (!existsSync(dump)) throw new Error('The dump file is gone from the server. Upload it again.')
  const rejected = await dumpRejection(dump, database.startsWith('postgres:'))
  if (rejected) throw new Error(rejected)
  await startBuilder(project, database, builder)
  report('importing')
  const source = await dumpStreams(dump, read => report('importing', read))
  const importing = builder.ddev(['import-db'])
  // A dump that breaks off mid-stream may still import cleanly, or fail on the cut statement: its own error is the real one.
  // EPIPE only means the import quit first.
  const [fed, imported] = await Promise.allSettled([pipeline([...source, importing.stdin!]), importing])
  if (fed.status === 'rejected' && (fed.reason as NodeJS.ErrnoException).code !== 'EPIPE') throw fed.reason
  if (imported.status === 'rejected') throw imported.reason
}

// Tables chosen while it runs are emptied in its database once the dump is in, so the dump is imported only once.
async function buildDbBase(projectId: number, builder: string): Promise<void> {
  const cancel = new AbortController()
  cancels.set(builder, cancel)
  const dir = join(dataDir(), 'db-bases', builder)
  const ddev = (args: string[]) => execa('ddev', args, { cwd: dir, env: DDEV_ENV, cancelSignal: cancel.signal })
  const report = buildProgress(projectId, builder)
  let job: EmptyJob | undefined
  try {
    const project = getProject(projectId)
    const dump = project?.dbDumpPath && join(projectDumpDir(projectId), basename(project.dbDumpPath))
    const database = project && await projectDatabase(project)
    if (!dump || !database) throw new Error('The project has no dump or no database type to build a base from')
    const self = { name: builder, dir, ddev }
    await importIntoBuilder(project, database, dump, self, report)
    job = emptyJobs.get(builder)
    if (job) await emptyAndExport(projectId, self, database, job, report, cancel.signal)
    else {
      report('finishing')
      if (!database.startsWith('postgres:')) await analyzeTables(builder)
    }
    await stopBuilder(self)
    if (!job && (job = emptyJobs.get(builder))) {
      await ddev(['start', '-y'])
      await emptyAndExport(projectId, self, database, job, report, cancel.signal)
      await stopBuilder(self)
    }
    cancel.signal.throwIfAborted()
    const ready: DbBase = { state: 'ready', volume: dbVolume(builder, database), database, builtAt: new Date().toISOString() }
    if (job) adoptEmptiedDump(projectId, builder, job, ready)
    else if (!advanceProjectDbBase(projectId, builder, ready)) await removeVolumes([ready.volume])
  }
  catch (e) {
    await execa('ddev', ['delete', '--omit-snapshot', '-y', builder], { cwd: dir, env: DDEV_ENV }).catch(() => {})
    if (job) rmSync(exportingPath(projectId, job, builder), { force: true })
    advanceProjectDbBase(projectId, builder, job ? replacementFailed(job.replacing, failureLine(e)) : { state: 'failed', error: failureLine(e) })
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
    await removeVolumes([`ddev-${builder}-snapshots`])
    running.delete(builder)
    cancels.delete(builder)
    emptyJobs.delete(builder)
    firstImports.delete(builder)
  }
}

export interface DumpFile {
  path: string
  name: string
}

interface EmptyJob {
  tables: string[]
  dump: DumpFile
  replacing: DbBaseReplacement
}

function emptyingFailed(base: DbBase | null | undefined): base is SettledDbBase {
  return !!base && base.state !== 'building' && !!base.replaceFailed && base.replaceFailed.sessionId === undefined
}

// Until the emptied database is exported, the project keeps the base and the dump it had:
// a failure, a cancel or a restart of Knecht leaves both as they were.
export function emptyDumpTables(project: Project, dump: DumpFile, tables: string[]): Project | undefined {
  const base = project.dbBase
  if (base?.state === 'building' && base.replacing) throw new Error('The base database is already building.')
  if (base?.state === 'building') {
    const job: EmptyJob = { tables, dump, replacing: { prior: null } }
    emptyJobs.set(base.builder, job)
    advanceProjectDbBase(project.id, base.builder, { ...base, replacing: job.replacing, emptying: tables.length })
    return getProject(project.id)
  }
  const prior = emptyingFailed(base) && !failureOnly(base) ? { ...base, replaceFailed: undefined } : base ?? null
  const builder = `${DB_BASE_PREFIX}${project.id}-${Date.now().toString(36)}`
  const job: EmptyJob = { tables, dump, replacing: { prior } }
  emptyJobs.set(builder, job)
  const updated = setProjectDbBase(project.id, { state: 'building', builder, step: 'starting', replacing: job.replacing, emptying: tables.length })
  running.set(builder, buildEmptiedDbBase(project, builder, job))
  return updated
}

function cleanedDumpName(name: string): string {
  return `${name.replace(/(?:\.(?:sql|gz|zip))+$/i, '') || 'dump'}.sql.gz`
}

// A rebuild reads the project's dump again and knows nothing of the selection: the export of the emptied database becomes that dump.
function emptiedDumpPath(projectId: number, job: EmptyJob): string {
  return join(projectDumpDir(projectId), cleanedDumpName(job.dump.name))
}

// Per builder: a cancelled build still tearing down must not remove the export of the one after it.
function exportingPath(projectId: number, job: EmptyJob, builder: string): string {
  return `${emptiedDumpPath(projectId, job)}.${builder}.exporting`
}

async function emptyAndExport(projectId: number, builder: Builder, database: string, job: EmptyJob, report: (step: BuildStep) => void, signal: AbortSignal): Promise<void> {
  report('emptying')
  await emptyTables(builder.name, database, job.tables, signal)
  report('exporting')
  if (!database.startsWith('postgres:')) await analyzeTables(builder.name)
  await builder.ddev(['export-db', `--file=${exportingPath(projectId, job, builder.name)}`])
}

function adoptEmptiedDump(projectId: number, builder: string, job: EmptyJob, ready: DbBase): void {
  const dump = emptiedDumpPath(projectId, job)
  // Only a build that still owns the project may write over a dump of the same name.
  if (!advanceProjectDbBase(projectId, builder, ready, { path: dump, sessionId: null })) throw new Error('Another import replaced this one.')
  renameSync(exportingPath(projectId, job, builder), dump)
  if (job.dump.path !== dump) rmSync(job.dump.path, { force: true })
  if (job.replacing.prior?.state === 'ready') void removeVolumes([job.replacing.prior.volume])
}

// A ready base is copied instead of imported again: the dump it was built from holds the same rows.
async function buildEmptiedDbBase(project: Project, builder: string, job: EmptyJob): Promise<void> {
  const cancel = new AbortController()
  cancels.set(builder, cancel)
  const dir = join(dataDir(), 'db-bases', builder)
  const ddev = (args: string[]) => execa('ddev', args, { cwd: dir, env: DDEV_ENV, cancelSignal: cancel.signal })
  const self = { name: builder, dir, ddev }
  const report = buildProgress(project.id, builder)
  const { prior } = job.replacing
  let volume: string | undefined
  try {
    let database: string | null
    if (prior?.state === 'ready' && await volumeExists(prior.volume)) {
      database = prior.database
      report('copying')
      volume = await freshDbVolume(builder, volumeKind(database))
      await copyVolume(prior.volume, volume)
      cancel.signal.throwIfAborted()
      await startBuilder(project, database, self)
    }
    else {
      database = await projectDatabase(project)
      if (!database) throw new Error('The project has no database type to import the dump into')
      volume = dbVolume(builder, database)
      await importIntoBuilder(project, database, job.dump.path, self, report)
    }
    await emptyAndExport(project.id, self, database, job, report, cancel.signal)
    await stopBuilder(self)
    cancel.signal.throwIfAborted()
    adoptEmptiedDump(project.id, builder, job, { state: 'ready', volume, database, builtAt: new Date().toISOString() })
  }
  catch (e) {
    await execa('ddev', ['delete', '--omit-snapshot', '-y', builder], { cwd: dir, env: DDEV_ENV }).catch(() => {})
    if (volume) await removeVolumes([volume])
    rmSync(exportingPath(project.id, job, builder), { force: true })
    advanceProjectDbBase(project.id, builder, cancel.signal.aborted ? restored(prior) : replacementFailed(job.replacing, failureLine(e)))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
    await removeVolumes([`ddev-${builder}-snapshots`])
    running.delete(builder)
    cancels.delete(builder)
    emptyJobs.delete(builder)
  }
}

const MYSQL_TABLES = `SELECT HEX(TABLE_NAME)
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE';
`

const POSTGRES_TABLES = `SELECT encode(convert_to(table_schema, 'UTF8'), 'hex'), encode(convert_to(table_name, 'UTF8'), 'hex')
FROM information_schema.tables
WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema');
`

interface DatabaseTable {
  name: string
  quoted: string
}

// Named as the scan of a dump names them: a PostgreSQL table outside the public schema carries its schema.
function databaseTables(stdout: string, postgres: boolean): DatabaseTable[] {
  return stdout.split('\n').filter(Boolean).map((line) => {
    const fields = line.split('\t').map(hex => Buffer.from(hex, 'hex').toString())
    const table = fields.pop()!
    const schema = fields.pop()
    const quoted = postgres
      ? `"${schema!.replaceAll('"', '""')}"."${table.replaceAll('"', '""')}"`
      : `\`${table.replaceAll('`', '``')}\``
    return { name: schema && schema !== 'public' ? `${schema}.${table}` : table, quoted }
  })
}

// In the running database, so no table but the selected ones loses a row: TRUNCATE ... CASCADE and a DELETE that
// fires ON DELETE CASCADE would empty tables nobody selected. PostgreSQL refuses a plain TRUNCATE of a referenced
// table, so its rows are deleted with the foreign key triggers off. VACUUM FULL then writes the table and its
// indexes anew: a plain VACUUM leaves the index pages, and with them the values of the deleted rows, in the volume.
async function emptyTables(builder: string, database: string, selected: string[], cancelSignal: AbortSignal): Promise<void> {
  const postgres = database.startsWith('postgres:')
  const client = postgres
    ? ['-e', 'PGPASSWORD=db', `ddev-${builder}-db`, 'psql', '-U', 'db', '-d', 'db', '-v', 'ON_ERROR_STOP=1', '-qAt', '-F', '\t']
    : [`ddev-${builder}-db`, 'sh', '-c', 'exec "$(command -v mariadb || command -v mysql)" -udb -pdb --batch --skip-column-names db']
  const sql = async (script: string) => (await execa('docker', ['exec', '-i', ...client], { input: script, cancelSignal })).stdout

  const existing = databaseTables(await sql(postgres ? POSTGRES_TABLES : MYSQL_TABLES), postgres)
  const targets = selected.map((name) => {
    const sameName = existing.filter(t => t.name.toLowerCase() === name.toLowerCase())
    // A server with lower_case_table_names stores the tables of a dump under lower-case names.
    const table = sameName.find(t => t.name === name) ?? (sameName.length === 1 ? sameName[0] : undefined)
    if (!table) throw new Error(`${name} is not a table of the imported database.`)
    return table
  })

  const empty = postgres
    ? ['SET session_replication_role = replica;', ...targets.map(t => `DELETE FROM ${t.quoted};`), ...targets.map(t => `VACUUM FULL ${t.quoted};`)]
    : ['SET FOREIGN_KEY_CHECKS = 0;', ...targets.map(t => `TRUNCATE TABLE ${t.quoted};`)]
  const check = targets.map((t, i) => `SELECT ${i}, CASE WHEN EXISTS (SELECT 1 FROM ${t.quoted}) THEN 1 ELSE 0 END`).join('\nUNION ALL ')
  const checked = (await sql(`${empty.join('\n')}\n${check};\n`)).split('\n').filter(Boolean).map(line => line.split('\t'))
  const filled = checked.find(([, rows]) => rows !== '0')
  if (filled) throw new Error(`${targets[Number(filled[0])]?.name ?? 'A table'} still has rows after it was emptied.`)
  if (checked.length !== targets.length) throw new Error('Could not check that the selected tables are empty.')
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
