import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { execa } from 'execa'
import { stringify } from 'yaml'
import { openPromise as openZip } from 'yauzl'
import type { DbBase, DbBuild, DbBuildSource, DbBuildStep, Project } from '#server/db/schema'
import { projectEnv } from '#shared/utils/env-spec'
import { gitProvider } from '#server/git'
import { advanceProjectDbBuild, getProject, listRunningDbBuilds, setProjectDbState, setProjectDump } from '#server/stores/projects'
import { getSessionRow } from '#server/stores/sessions'
import { ddevErrorLine } from '#server/utils/ddev-error'
import { dumpFormat, dumpRejection, zipSqlEntry } from '#server/utils/dump'
import { dataDir, partialArchive, projectDumpDir, removeFile, removeTree, replaceFile, sessionArchiveDir, sessionSandboxName } from '#server/utils/storage'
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

function runningBuild(project: Project | undefined): (DbBuild & { state: 'running' }) | undefined {
  const build = project?.dbBuild
  return build?.state === 'running' && running.has(build.builder) ? build : undefined
}

export async function waitForDbBaseBuild(projectId: number, signal?: AbortSignal): Promise<void> {
  const builder = runningBuild(getProject(projectId))?.builder
  const build = builder ? running.get(builder) : undefined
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
  const env = projectEnv(project)
  if (!env.hasDb.value) return null
  if (env.source === 'generated') return env.database.value
  return databaseKey(project.ddevEnv?.dbType ?? null, project.ddevEnv?.dbVersion ?? null)
}

// Without ddev's default, which is never PostgreSQL: an upload is checked where ddev may not have started yet.
export function projectUsesPostgres(project: Project): boolean {
  const env = projectEnv(project)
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

// The only way a session gets the project's data. A base that is missing without a failed build
// behind it is built again, and the boot waits for it.
export async function sessionDbBase(projectId: number, checkoutDir: string, log: (text: string) => void, signal?: AbortSignal): Promise<ReadyDbBase> {
  const database = await sessionDatabase(checkoutDir)
  let waited = false
  while (true) {
    const project = getProject(projectId)
    // Without its row an import never shows as started, and this loop would start one after the other.
    if (!project) throw new Error('The project no longer exists.')
    const { dbBase: base, dbBuild: build } = project
    if (runningBuild(project)) {
      log(`\n▶ Waiting for the dump import\n`)
      await untimed(() => waitForDbBaseBuild(projectId, signal))
      waited = true
      continue
    }
    if (base?.database === database && await volumeExists(base.volume)) return { volume: base.volume, database: base.database }
    // ddev refuses to start on a volume of another database type or version. A base the project itself
    // has moved on from is built again; a branch with a database of its own cannot start.
    if (base && base.database !== database && (waited || await projectDatabase(project) !== database)) {
      throw new Error(`This branch uses ${database ?? 'no database'}, but the dump was imported into ${base.database}.`)
    }
    // A failed copy of a session says nothing about the dump, and an interrupted build gets one more try.
    if (!base && build?.state === 'failed' && (waited || !(build.interrupted || build.from === 'session'))) {
      throw new Error(`${build.from === 'session' ? 'Copying the database of a session failed' : 'Dump import failed'}: ${build.error}`)
    }
    if (waited) throw new Error('The dump import did not finish. Restart it in the project settings.')
    // Another boot may have started or finished a build during the lookups.
    const current = getProject(projectId)
    if (runningBuild(current) || current?.dbBase?.volume !== base?.volume) continue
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

export async function removeDbVolumes(sessionId: number): Promise<void> {
  for (const kind of DB_VOLUME_KINDS) await execa('docker', ['volume', 'rm', '-f', `${sessionSandboxName(sessionId)}-${kind}`])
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

export function removeArchivedDb(archiveDir: string): void {
  for (const kind of DB_VOLUME_KINDS) removeFile(join(archiveDir, dbArchiveName(kind)))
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
    replaceFile(partial, join(archiveDir, file))
    return
  }
}

export async function restoreDbVolume(sessionId: number, archive: string): Promise<void> {
  const kind = archivedKind(archive)
  if (!kind) throw new Error(`Not a database volume archive: ${archive}`)
  await unpackVolume(archive, await freshDbVolume(sessionSandboxName(sessionId), kind))
}

function newBuilder(projectId: number): string {
  return `${DB_BASE_PREFIX}${projectId}-${Date.now().toString(36)}`
}

function sourceOf(build: DbBuildSource): DbBuildSource {
  return build.from === 'session' ? { from: 'session', sessionId: build.sessionId } : { from: 'dump' }
}

// A base no longer stands for a dump that is imported again, so it goes right away.
export function startDbBaseBuild(projectId: number, first = false): Project | undefined {
  const prior = getProject(projectId)
  const builder = newBuilder(projectId)
  const source: DbBuildSource = { from: 'dump', ...(first && { first: true as const }) }
  const project = setProjectDbState(projectId, { dbBase: null, dbBuild: { ...source, state: 'running', builder, step: 'starting' } })
  retire(prior)
  void runBuild(projectId, builder, source, b => buildFromDump(projectId, b)).catch(() => {})
  return project
}

export function dropDbBase(projectId: number): void {
  const prior = getProject(projectId)
  setProjectDbState(projectId, { dbBase: null, dbBuild: null })
  retire(prior)
}

function retire(prior: Project | undefined): void {
  if (prior?.dbBase) void removeVolumes([prior.dbBase.volume])
  if (prior?.dbBuild?.state === 'running') cancels.get(prior.dbBuild.builder)?.abort()
}

// Cancelling the first import of a dump drops the dump as well: no dump is kept without its import.
export function cancelDbBaseBuild(projectId: number): void {
  const project = getProject(projectId)
  const build = project?.dbBuild
  if (build?.state !== 'running') return
  cancels.get(build.builder)?.abort()
  setProjectDbState(projectId, { dbBuild: null })
  if (build.from === 'dump' && build.first && project?.dbDumpPath) {
    removeFile(join(projectDumpDir(projectId), basename(project.dbDumpPath)))
    setProjectDump(projectId, null)
  }
}

// Tables chosen while the dump is imported are emptied in that import. Otherwise a ready base is copied, or
// the dump imported again. The selection stays with the dump until an emptied export replaces it, so no base
// built from that dump keeps the rows, also after a failure, a cancel or a restart of Knecht.
export function emptyDumpTables(projectId: number, tables: string[]): Project | undefined {
  const project = getProject(projectId)
  const build = project?.dbBuild
  const building = build?.state === 'running'
  if (building && (build.from === 'session' || project?.dbEmptyTables)) throw new Error('The base database is already building.')
  if (building) return setProjectDbState(projectId, { dbEmptyTables: tables })
  const builder = newBuilder(projectId)
  const updated = setProjectDbState(projectId, { dbEmptyTables: tables, dbBuild: { from: 'dump', state: 'running', builder, step: 'starting' } })
  void runBuild(projectId, builder, { from: 'dump' }, b => buildFromDump(projectId, b)).catch(() => {})
  return updated
}

export function replaceDbBaseWithSession(sessionId: number, log: (text: string) => void = () => {}, signal?: AbortSignal): Promise<void> {
  const session = getSessionRow(sessionId)
  const project = session && getProject(session.projectId)
  if (!project) throw new Error('Session or project not found')
  const prior = project.dbBuild
  if (prior?.state === 'running') throw new Error(`${prior.from === 'session' ? 'The database of a session is already being copied' : 'The project is importing a dump'}. Try again once that is done.`)
  const builder = newBuilder(project.id)
  const source: DbBuildSource = { from: 'session', sessionId }
  setProjectDbState(project.id, { dbBuild: { ...source, state: 'running', builder, step: 'copying' } })
  const build = runBuild(project.id, builder, source, b => buildFromSession(project.id, sessionId, b, log))
  signal?.addEventListener('abort', () => cancels.get(builder)?.abort(), { once: true })
  return build
}

interface Builder {
  name: string
  dir: string
  signal: AbortSignal
  ddev: (args: string[]) => ReturnType<typeof execa>
  report: (step: DbBuildStep, percent?: number) => void
}

interface Built {
  base: DbBase
  /** The export the base was made from, which becomes the project's dump. */
  dump?: { exported: string, path: string, sessionId: number | null }
}

// Next to the base and dump it replaces: only a build that succeeds and still owns the project changes them.
function runBuild(projectId: number, builder: string, source: DbBuildSource, work: (b: Builder) => Promise<Built>): Promise<void> {
  const cancel = new AbortController()
  cancels.set(builder, cancel)
  const dir = join(dataDir(), 'db-bases', builder)
  const b: Builder = {
    name: builder,
    dir,
    signal: cancel.signal,
    ddev: args => execa('ddev', args, { cwd: dir, env: DDEV_ENV, cancelSignal: cancel.signal }),
    report: buildProgress(projectId, builder),
  }
  const build = (async () => {
    try {
      mkdirSync(dir, { recursive: true })
      const built = await work(b)
      cancel.signal.throwIfAborted()
      adopt(projectId, builder, built)
    }
    catch (e) {
      await execa('ddev', ['delete', '--omit-snapshot', '-y', builder], { cwd: dir, env: DDEV_ENV }).catch(() => {})
      await removeVolumes(DB_VOLUME_KINDS.map(kind => `${builder}-${kind}`))
      if (cancel.signal.aborted) {
        advanceProjectDbBuild(projectId, builder, { dbBuild: null })
        throw new Error('Cancelled', { cause: e })
      }
      const error = failureLine(e)
      const at = getProject(projectId)?.dbBuild
      advanceProjectDbBuild(projectId, builder, { dbBuild: { ...sourceOf(source), state: 'failed', error, step: at?.state === 'running' ? at.step : undefined } })
      throw new Error(error, { cause: e })
    }
    finally {
      await removeTree(dir)
      await removeVolumes([`ddev-${builder}-snapshots`])
      running.delete(builder)
      cancels.delete(builder)
    }
  })()
  running.set(builder, build.catch(() => {}))
  return build
}

function adopt(projectId: number, builder: string, { base, dump }: Built): void {
  const prior = getProject(projectId)
  const patch = dump ? { dbDumpPath: dump.path, dbDumpSessionId: dump.sessionId, dbEmptyTables: null } : {}
  if (!advanceProjectDbBuild(projectId, builder, { dbBuild: null, dbBase: base, ...patch })) throw new Error('Another import replaced this one.')
  // Only now: a build that no longer owns the project must not write over a dump of the same name.
  if (dump) {
    replaceFile(dump.exported, dump.path)
    const old = prior?.dbDumpPath && join(projectDumpDir(projectId), basename(prior.dbDumpPath))
    if (old && old !== dump.path) removeFile(old)
  }
  if (prior?.dbBase && prior.dbBase.volume !== base.volume) void removeVolumes([prior.dbBase.volume])
}

function buildProgress(projectId: number, builder: string) {
  let importingSince: string | undefined
  let percent: number | undefined
  return (step: DbBuildStep, next = percent) => {
    if (step === 'importing' && importingSince && next === percent) return
    percent = next
    importingSince ??= new Date().toISOString()
    const build = getProject(projectId)?.dbBuild
    if (build?.state !== 'running' || build.builder !== builder) return
    advanceProjectDbBuild(projectId, builder, { dbBuild: { ...build, step, importingSince, percent } })
  }
}

// Inside the builder's folder: whatever removes a builder, even after a restart, removes its export with it.
function exportPath(b: Builder): string {
  return join(b.dir, 'export')
}

async function buildFromSession(projectId: number, sessionId: number, b: Builder, log: (text: string) => void): Promise<Built> {
  const project = getProject(projectId)
  if (!project) throw new Error('The project no longer exists.')
  const name = sessionSandboxName(sessionId)
  const exportFrom = (ddevName: string) => {
    log(`\n▶ Exporting the database as the project's dump\n`)
    return exportDatabase(b, ddevName)
  }
  const copy = () => {
    log(`\n▶ Copying the database of the session\n`)
    return copySessionDbVolume(sessionId, b.name)
  }
  const built = async (volume: string, exported: string): Promise<Built> => ({
    base: { volume, database: await volumeDatabase(volume), builtAt: new Date().toISOString() },
    dump: { exported, path: join(projectDumpDir(projectId), `session-${sessionId}-${b.name.split('-').pop()}.sql.gz`), sessionId },
  })
  // A database that runs is exported right there. Any other one first has to run in a builder, which takes much longer.
  const { volume, exported } = await inMailbox(sessionId, null, async () => {
    if (!await databaseRuns(name)) return { volume: await copy() }
    const exported = await exportFrom(name)
    const database = await volumeDatabase(await sessionDbVolume(name))
    try {
      // The files are only whole while the database is down.
      await stopDatabase(name, database)
      return { volume: await copy(), exported }
    }
    finally {
      await startDbContainer(`ddev-${name}-db`)
    }
  })
  b.signal.throwIfAborted()
  if (exported) return built(volume, exported)
  const database = await volumeDatabase(volume)
  await startBuilder(project, database, b)
  const fromBuilder = await exportFrom(b.name)
  await stopBuilder(database, b)
  return built(volume, fromBuilder)
}

async function sessionDbVolume(ddevName: string): Promise<string> {
  const volumes = await Promise.all(DB_VOLUME_KINDS.map(async kind => await volumeExists(`${ddevName}-${kind}`) ? `${ddevName}-${kind}` : null))
  const volume = volumes.find(v => !!v)
  if (!volume) throw new Error('This session has no database.')
  return volume
}

async function copySessionDbVolume(sessionId: number, builder: string): Promise<string> {
  const archive = getSessionRow(sessionId)?.envState === 'archived' ? archivedDbVolume(sessionArchiveDir(sessionId)) : null
  if (archive) {
    const volume = await freshDbVolume(builder, archivedKind(archive)!)
    await unpackVolume(archive, volume)
    return volume
  }
  const from = await sessionDbVolume(sessionSandboxName(sessionId))
  const volume = await freshDbVolume(builder, DB_VOLUME_KINDS.find(kind => from.endsWith(kind))!)
  await copyVolume(from, volume)
  return volume
}

function databaseRuns(ddevName: string): Promise<boolean> {
  return execa('docker', ['inspect', '-f', '{{.State.Running}}', `ddev-${ddevName}-db`]).then(r => r.stdout.trim() === 'true', () => false)
}

async function exportDatabase(b: Builder, ddevName: string): Promise<string> {
  b.report('exporting')
  const exported = exportPath(b)
  await b.ddev(['export-db', ddevName, `--file=${exported}`])
  return exported
}

// Back to accepting connections before the session's next command runs against it.
async function startDbContainer(container: string): Promise<void> {
  await execa('docker', ['start', container])
  for (let waited = 0; waited < 120; waited++) {
    const { stdout } = await execa('docker', ['inspect', '-f', '{{.State.Health.Status}}', container])
    if (stdout.trim() === 'healthy') return
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('The database of the session did not start again after the copy. Stop the environment and start it again.')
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

// Tables chosen while it runs are emptied in its database once the dump is in, so the dump is imported only once.
async function buildFromDump(projectId: number, b: Builder): Promise<Built> {
  const project = getProject(projectId)
  const base = project?.dbBase
  let database: string | null
  if (project?.dbEmptyTables && base && await volumeExists(base.volume)) {
    // A ready base holds the rows of the dump it was built from.
    database = base.database
    b.report('copying')
    await copyVolume(base.volume, await freshDbVolume(b.name, volumeKind(database)))
    b.signal.throwIfAborted()
    await startBuilder(project, database, b)
  }
  else {
    const dump = project?.dbDumpPath && join(projectDumpDir(projectId), basename(project.dbDumpPath))
    database = project ? await projectDatabase(project) : null
    if (!project || !dump || !database) throw new Error('The project has no dump or no database type to build a base from')
    await importIntoBuilder(project, database, dump, b)
  }
  let dump = await emptyChosenTables(projectId, database, b)
  if (!dump) {
    b.report('finishing')
    if (!database.startsWith('postgres:')) await analyzeTables(b.name)
  }
  await stopBuilder(database, b)
  if (!dump && getProject(projectId)?.dbEmptyTables) {
    await b.ddev(['start', '-y'])
    dump = await emptyChosenTables(projectId, database, b)
    await stopBuilder(database, b)
  }
  return { base: { volume: dbVolume(b.name, database), database, builtAt: new Date().toISOString() }, dump }
}

async function startBuilder(project: Project, database: string, b: Builder): Promise<void> {
  // Settings like lower_case_table_names are fixed into the data files, so the base must be built under the repo's own.
  const repoConfig = database.startsWith('postgres:') ? {} : await gitProvider(project).readDir(project, '.ddev/mysql', project.defaultBranch)
  await writeBuilderConfig(b.dir, b.name, database, repoConfig)
  await b.ddev(['start', '-y'])
}

// ddev stop gives the db 10s, too short to flush a large buffer pool: every clone would then start in crash recovery.
async function stopDatabase(ddevName: string, database: string): Promise<void> {
  if (!database.startsWith('postgres:')) await shrinkRedoLog(ddevName)
  await execa('docker', ['stop', '--time', '3600', `ddev-${ddevName}-db`])
}

async function stopBuilder(database: string, b: Builder): Promise<void> {
  await stopDatabase(b.name, database)
  await b.ddev(['stop', '--unlist', b.name])
}

async function importIntoBuilder(project: Project, database: string, dump: string, b: Builder): Promise<void> {
  if (!existsSync(dump)) throw new Error('The dump file is gone from the server. Upload it again.')
  const rejected = await dumpRejection(dump, database.startsWith('postgres:'))
  if (rejected) throw new Error(rejected)
  await startBuilder(project, database, b)
  b.report('importing')
  const source = await dumpStreams(dump, read => b.report('importing', read))
  const importing = b.ddev(['import-db'])
  // A dump that breaks off mid-stream may still import cleanly, or fail on the cut statement: its own error is the real one.
  // EPIPE only means the import quit first.
  const [fed, imported] = await Promise.allSettled([pipeline([...source, importing.stdin!]), importing])
  if (fed.status === 'rejected' && (fed.reason as NodeJS.ErrnoException).code !== 'EPIPE') throw fed.reason
  if (imported.status === 'rejected') throw imported.reason
}

function cleanedDumpName(name: string): string {
  return `${name.replace(/(?:\.(?:sql|gz|zip))+$/i, '') || 'dump'}.sql.gz`
}

// A rebuild reads the project's dump again: the export of the emptied database becomes that dump.
async function emptyChosenTables(projectId: number, database: string, b: Builder): Promise<Built['dump']> {
  const project = getProject(projectId)
  const tables = project?.dbEmptyTables
  if (!project || !tables?.length) return undefined
  b.report('emptying')
  await emptyTables(b.name, database, tables, b.signal)
  if (!database.startsWith('postgres:')) await analyzeTables(b.name)
  const exported = await exportDatabase(b, b.name)
  return { exported, path: join(projectDumpDir(projectId), cleanedDumpName(basename(project.dbDumpPath ?? 'dump'))), sessionId: null }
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

// Every session copies the log the import needed large. Only MariaDB 10.9 and later run what is in the comment;
// the others cannot shrink it while they run and keep theirs, as does a server that refuses.
const SHRINK_REDO_LOG = 'SET @shrunk = 1 /*M!100900 , GLOBAL innodb_log_file_size = 16777216 */'

async function shrinkRedoLog(ddevName: string): Promise<void> {
  await execa('docker', [
    'exec', `ddev-${ddevName}-db`, 'sh', '-c',
    'exec "$(command -v mariadb || command -v mysql)" -uroot -proot -e "$0"', SHRINK_REDO_LOG,
  ]).catch(() => {})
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
  for (const { id, build } of listRunningDbBuilds()) {
    if (running.has(build.builder)) continue
    await execa('ddev', ['delete', '--omit-snapshot', '-y', build.builder], { env: DDEV_ENV }).catch(() => {})
    await removeTree(join(dataDir(), 'db-bases', build.builder))
    advanceProjectDbBuild(id, build.builder, { dbBuild: { ...sourceOf(build), state: 'failed', error: 'Interrupted by a restart of Knecht', step: build.step, interrupted: true } })
  }
}
