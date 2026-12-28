import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { execa } from 'execa'
import semver from 'semver'
import { listProjects } from '#server/stores/projects'
import type { DbBase } from '#server/db/schema'
import { GC_AUTO_CATEGORIES, type GcCategory } from '#shared/utils/gc'
import { dataDir, PACKAGE_CACHE_PREFIX, projectsDir, removeFile, removeTree } from '#server/utils/storage'
import { DDEV_ENV, ddevWebImage, removeEnvStack, SHARED_WEB_IMAGE_REPO, sharedWebImage } from '#server/daemon/sandbox'
import { removeSandboxTree } from '#server/daemon/sandbox-files'
import { DB_BASE_PREFIX, dbBaseBuilding } from '#server/daemon/db-base'
import { envTransition, stopStrayStacks } from '#server/daemon/envs'
import { removeWorkspace, WORKSPACE_LABEL, workspaceContainerName } from '#server/daemon/workspace'
import { listSessionIds, listSessionsInEnvState } from '#server/stores/sessions'
import { listRunIds } from '#server/stores/runs'
import { deleteToolCallsBefore } from '#server/stores/tool-calls'
import { runLogsDir } from '#server/utils/run-logs'
import { clearModelCatalogCache } from '#server/utils/ai-catalog'
import { ANY_RELEASE_TAG_RE, clearVersionCache, currentVersion } from '#server/utils/version'
import { IMAGE as RELEASE_IMAGE } from '#server/daemon/update'
import { useStorage } from 'nitropack/runtime'

const TOOL_CALL_RETENTION_MS = 90 * 24 * 60 * 60_000
const PACKAGE_CACHE_MAX_AGE_DAYS = 30
// A recent file may belong to an upload in progress, or one that finished after `projects` was read.
const DUMP_FILE_GRACE_MS = 60 * 60_000
// pnpm and bun stores are left alone: both trust their index over the files on disk.
const PACKAGE_CACHE_DIRS = ['npm/_cacache', 'composer', 'yarn']

export interface GcResult {
  sandboxes: string[]
  checkouts: string[]
  archives: string[]
  runLogs: string[]
  dumpDirs: string[]
  dumpFiles: string[]
  dbBases: string[]
  sharedDirs: string[]
  memoryDirs: string[]
  images: string[]
  packageCache: string[]
  dockerPruned: string[]
  appCache: string[]
}

export async function collectGarbage(categories: readonly GcCategory[] = GC_AUTO_CATEGORIES): Promise<GcResult> {
  const liveSessions = new Set(listSessionIds())

  const result: GcResult = { sandboxes: [], checkouts: [], archives: [], runLogs: [], dumpDirs: [], dumpFiles: [], dbBases: [], sharedDirs: [], memoryDirs: [], images: [], packageCache: [], dockerPruned: [], appCache: [] }
  if (categories.includes('sessions')) {
    result.sandboxes = [...await reapOrphanSandboxes(liveSessions), ...await stopStrayStacks(), ...await reapOrphanWorkspaces(liveSessions), ...await reapOrphanSessionVolumes()]
    result.checkouts = await reapOrphanCheckouts(liveSessions)
    result.archives = await reapOrphanArchives(liveSessions)
    result.runLogs = reapOrphanRunLogs(new Set(listRunIds()))
  }
  if (categories.includes('projects')) {
    // Read here: a project created while the checkouts above were removed is a live one.
    const projects = listProjects()
    const liveProjects = new Set(projects.map(p => p.id))
    result.dumpDirs = await reapOrphanDumpDirs(liveProjects)
    result.dumpFiles = reapStaleDumpFiles(projects)
    result.dbBases = [...await reapStaleBuilders(), ...await reapOrphanDbBases(projects)]
    result.sharedDirs = await reapOrphanSharedDirs(liveProjects)
    result.memoryDirs = await reapOrphanMemoryDirs(liveProjects)
    result.packageCache = await reapOrphanPackageCaches(liveProjects)
  }
  if (categories.includes('images')) {
    result.images = await reapStaleImages()
    result.dockerPruned = await pruneHostDocker()
  }
  if (categories.includes('packageCache')) result.packageCache.push(...await reapOldPackageFiles())
  if (categories.includes('appCache')) result.appCache = await clearAppCache()
  deleteToolCallsBefore(new Date(Date.now() - TOOL_CALL_RETENTION_MS))

  return result
}

async function reapOrphanSandboxes(liveSessions: Set<number>): Promise<string[]> {
  const orphans = new Map<number, string>()
  try {
    const { stdout } = await execa('docker', ['ps', '-a', '--filter', 'label=com.ddev.site-name', '--format', '{{.Label "com.ddev.site-name"}}'])
    for (const line of stdout.split('\n')) {
      const sessionId = Number(line.trim().match(/^knecht-run-(\d+)$/)?.[1])
      if (!sessionId || liveSessions.has(sessionId)) continue
      orphans.set(sessionId, `knecht-run-${sessionId}`)
    }
  }
  catch {
    return []
  }
  const removed: string[] = []
  for (const [sessionId, name] of orphans) {
    await removeEnvStack(sessionId)
    removed.push(name)
  }
  return removed
}

// The network outlives a container that `--rm` removed on a docker restart.
async function reapOrphanWorkspaces(liveSessions: Set<number>): Promise<string[]> {
  const orphans = new Set<number>()
  try {
    const format = `{{.Label "${WORKSPACE_LABEL}"}}`
    const [{ stdout: containers }, { stdout: networks }] = await Promise.all([
      execa('docker', ['ps', '-a', '--filter', `label=${WORKSPACE_LABEL}`, '--format', format]),
      execa('docker', ['network', 'ls', '--filter', `label=${WORKSPACE_LABEL}`, '--format', format]),
    ])
    for (const line of `${containers}\n${networks}`.split('\n')) {
      const sessionId = Number(line.trim())
      if (sessionId && !liveSessions.has(sessionId)) orphans.add(sessionId)
    }
  }
  catch {
    return []
  }
  const removed: string[] = []
  for (const sessionId of orphans) {
    await removeWorkspace(sessionId)
    removed.push(workspaceContainerName(sessionId))
  }
  return removed
}

// A teardown whose `ddev delete` failed leaves them, and an archived session keeps its database as a file.
export function staleSessionVolumes(volumes: string[], hasStack: (sessionId: number) => boolean): string[] {
  return volumes.flatMap((line) => {
    const [name = '', project = ''] = line.split('\t')
    const sessionId = Number(/^ddev-knecht-run-(\d+)$/.exec(project.trim())?.[1])
    return sessionId && !hasStack(sessionId) ? [name.trim()] : []
  })
}

async function reapOrphanSessionVolumes(): Promise<string[]> {
  let volumes: string[]
  try {
    const { stdout } = await execa('docker', ['volume', 'ls', '--filter', 'label=com.docker.compose.project', '--format', '{{.Name}}\t{{.Label "com.docker.compose.project"}}'])
    volumes = stdout.split('\n').filter(Boolean)
  }
  catch {
    return []
  }
  const withStack = new Set([...listSessionsInEnvState('up'), ...listSessionsInEnvState('stopped')].map(s => s.id))
  const hasStack = (id: number) => withStack.has(id) || envTransition(id) !== null
  const removed: string[] = []
  for (const volume of staleSessionVolumes(volumes, hasStack)) {
    try {
      await execa('docker', ['volume', 'rm', volume])
      removed.push(volume)
    }
    catch {
      // In use.
    }
  }
  return removed
}

function reapOrphanCheckouts(liveSessions: Set<number>): Promise<string[]> {
  return removeOrphanDirs(projectsDir(), /^run-(\d+)$/, id => !liveSessions.has(id))
}

function reapOrphanArchives(liveSessions: Set<number>): Promise<string[]> {
  return removeOrphanDirs(join(dataDir(), 'archives'), /^run-(\d+)$/, id => !liveSessions.has(id))
}

export function reapOrphanRunLogs(liveRuns: Set<number>, now = Date.now()): string[] {
  const dir = runLogsDir()
  const removed = orphansIn(dir, /^(\d+)\.log(?:\.gz)?$/, id => !liveRuns.has(id))
  for (const name of removed) rmSync(join(dir, name), { force: true })
  if (!existsSync(dir)) return removed
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.partial')) continue
    const stat = statSync(join(dir, name), { throwIfNoEntry: false })
    if (stat && now - stat.mtimeMs >= DUMP_FILE_GRACE_MS) {
      rmSync(join(dir, name), { force: true })
      removed.push(name)
    }
  }
  return removed
}

function reapOrphanDumpDirs(liveProjects: Set<number>): Promise<string[]> {
  return removeOrphanDirs(join(dataDir(), 'dumps'), /^(\d+)$/, id => !liveProjects.has(id))
}

// A folder merely removed from projects.sharedFolders keeps its data on purpose.
function reapOrphanSharedDirs(liveProjects: Set<number>): Promise<string[]> {
  return removeOrphanDirs(join(dataDir(), 'shared'), /^(\d+)$/, id => !liveProjects.has(id))
}

function reapOrphanMemoryDirs(liveProjects: Set<number>): Promise<string[]> {
  return removeOrphanDirs(join(dataDir(), 'memory'), /^(\d+)$/, id => !liveProjects.has(id))
}

function reapStaleDumpFiles(projects: { id: number, dbDumpPath: string | null }[]): string[] {
  const removed: string[] = []
  for (const project of projects) {
    const dir = join(dataDir(), 'dumps', String(project.id))
    if (!existsSync(dir)) continue
    const keep = project.dbDumpPath ? basename(project.dbDumpPath) : null
    const files = readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const stat = entry.isFile() ? statSync(join(dir, entry.name), { throwIfNoEntry: false }) : undefined
      return stat ? [{ name: entry.name, mtimeMs: stat.mtimeMs }] : []
    })
    for (const name of staleDumpFiles(files, keep, Date.now())) {
      removeFile(join(dir, name))
      removed.push(join(String(project.id), name))
    }
  }
  return removed
}

export function staleDumpFiles(files: { name: string, mtimeMs: number }[], keep: string | null, now: number): string[] {
  return files
    .filter(f => f.name !== keep && now - f.mtimeMs >= DUMP_FILE_GRACE_MS)
    .map(f => f.name)
}

function orphansIn(dir: string, pattern: RegExp, isOrphan: (id: number) => boolean): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => {
    const id = Number(name.match(pattern)?.[1])
    return id && isOrphan(id)
  })
}

async function removeOrphanDirs(dir: string, pattern: RegExp, isOrphan: (id: number) => boolean): Promise<string[]> {
  const removed: string[] = []
  for (const name of orphansIn(dir, pattern, isOrphan)) {
    try {
      await removeSandboxTree(join(dir, name))
      removed.push(name)
    }
    catch (e) {
      console.error(`[gc] removing ${join(dir, name)} failed, retried on the next run:`, (e as Error).message)
    }
  }
  return removed
}

export function staleBuilders(containers: string[], building: (name: string) => boolean): string[] {
  const builders = containers.flatMap((name) => {
    const builder = new RegExp(`^ddev-(${DB_BASE_PREFIX}.+)-(web|db)$`).exec(name)?.[1]
    return builder ? [builder] : []
  })
  return [...new Set(builders)].filter(builder => !building(builder))
}

// The cleanup after an interrupted build runs once and may fail; this catches what it left.
async function reapStaleBuilders(): Promise<string[]> {
  let containers: string[]
  try {
    const { stdout } = await execa('docker', ['ps', '-a', '--format', '{{.Names}}', '--filter', `name=ddev-${DB_BASE_PREFIX}`])
    containers = stdout.split('\n').map(c => c.trim()).filter(Boolean)
  }
  catch {
    return []
  }
  const removed: string[] = []
  for (const builder of staleBuilders(containers, dbBaseBuilding)) {
    try {
      await execa('ddev', ['delete', '--omit-snapshot', '-y', builder], { env: DDEV_ENV })
      await removeTree(join(dataDir(), 'db-bases', builder))
      removed.push(builder)
    }
    catch {
      // Retried on the next run.
    }
  }
  return removed
}

// A volume still copied into a booting session refuses removal and is retried on the next run.
async function reapOrphanDbBases(projects: { dbBase: DbBase | null }[]): Promise<string[]> {
  const keep = new Set(projects.flatMap(p => p.dbBase ? [p.dbBase.volume] : []))
  let volumes: string[]
  try {
    const { stdout } = await execa('docker', ['volume', 'ls', '-q', '--filter', `name=${DB_BASE_PREFIX}`])
    volumes = stdout.split('\n').map(v => v.trim()).filter(Boolean)
  }
  catch {
    return []
  }
  const removed: string[] = []
  for (const volume of volumes) {
    if (keep.has(volume) || dbBaseBuilding(volume)) continue
    try {
      await execa('docker', ['volume', 'rm', volume])
      removed.push(volume)
    }
    catch {
      // In use.
    }
  }
  return removed
}

export interface ImageKeep {
  ddevTag: string | null
  sharedWebTag: string | null
  sessions: Set<number>
  building: (tag: string) => boolean
}

// ddev tags one image pair per project name and never removes it, and a ddev upgrade leaves the old version's set behind.
export function staleImages(images: string[], keep: ImageKeep): string[] {
  return images.filter((image) => {
    const [repo = '', tag = ''] = image.split(':')
    const session = /-knecht-run-(\d+)(?:-.+)?-built$/.exec(tag)
    if (session && !keep.sessions.has(Number(session[1]))) return true
    if (!repo.startsWith('ddev/') && repo !== 'postgres' && repo !== 'knecht-workspace' && repo !== SHARED_WEB_IMAGE_REPO) return false
    // ddev builds on the official postgres image, whose tag names no ddev version.
    const current = repo === 'postgres' ? null : repo === SHARED_WEB_IMAGE_REPO ? keep.sharedWebTag : keep.ddevTag
    // The next start builds the session's image for the current version anyway.
    if (session) return !!current && /^v\d/.test(tag) && !tag.startsWith(`${current}-`)
    if (/-knecht-base-.+-built$/.test(tag)) return !keep.building(tag)
    if (!current || !/^v\d/.test(tag)) return false
    return tag !== current && !tag.startsWith(`${current}-`)
  })
}

// Only older ones: an update pulls the new release before it switches to it.
export function staleReleaseImages(images: string[], current: string): string[] {
  if (!ANY_RELEASE_TAG_RE.test(current)) return []
  return images.filter((image) => {
    const [repo, tag = ''] = image.split(/:(?=[^:]+$)/)
    return repo === RELEASE_IMAGE && ANY_RELEASE_TAG_RE.test(tag) && semver.lt(tag, current)
  })
}

async function reapStaleImages(): Promise<string[]> {
  let images: string[]
  try {
    const { stdout } = await execa('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'])
    images = stdout.split('\n').map(i => i.trim()).filter(Boolean)
  }
  catch {
    return []
  }
  // A stopped session boots from its image again; a restore builds one before the session is 'up'.
  const sessions = new Set([
    ...[...listSessionsInEnvState('up'), ...listSessionsInEnvState('stopped')].map(s => s.id),
    ...listSessionIds().filter(id => envTransition(id) !== null),
  ])
  const tagOf = (image: Promise<string>) => image.then(i => i.split(':').at(-1) ?? null, () => null)
  const [ddevTag, sharedWebTag] = await Promise.all([tagOf(ddevWebImage()), tagOf(sharedWebImage())])
  const removed: string[] = []
  for (const image of [...staleImages(images, { ddevTag, sharedWebTag, sessions, building: dbBaseBuilding }), ...staleReleaseImages(images, currentVersion())]) {
    try {
      await execa('docker', ['rmi', image])
      removed.push(image)
    }
    catch {
      // In use.
    }
  }
  return removed
}

async function packageCaches(): Promise<string[]> {
  const { stdout } = await execa('docker', ['volume', 'ls', '-q', '--filter', `name=${PACKAGE_CACHE_PREFIX}`], { reject: false })
  return stdout.split('\n').filter(volume => volume.startsWith(PACKAGE_CACHE_PREFIX))
}

// The one without a project is from when all of them shared it.
export function stalePackageCaches(volumes: string[], liveProjects: Set<number>): string[] {
  return volumes.filter(volume => !liveProjects.has(Number(volume.slice(PACKAGE_CACHE_PREFIX.length + 1))))
}

async function reapOrphanPackageCaches(liveProjects: Set<number>): Promise<string[]> {
  const removed: string[] = []
  for (const volume of stalePackageCaches(await packageCaches(), liveProjects)) {
    // One in use stays until the next run.
    const { failed } = await execa('docker', ['volume', 'rm', volume], { reject: false })
    if (!failed) removed.push(volume)
  }
  return removed
}

async function reapOldPackageFiles(): Promise<string[]> {
  try {
    const volumes = await packageCaches()
    if (!volumes.length) return []
    const { stdout } = await execa('docker', [
      'run', '--rm', '--user', '0:0', '--entrypoint', 'sh',
      ...volumes.flatMap(volume => ['-v', `${volume}:/cache/${volume}`]),
      await ddevWebImage(),
      '-c', `find ${PACKAGE_CACHE_DIRS.map(dir => `/cache/*/${dir}`).join(' ')} -type f -atime +${PACKAGE_CACHE_MAX_AGE_DAYS} -print -delete 2>/dev/null | wc -l`,
    ])
    const files = Number(stdout.trim())
    return files > 0 ? [`${files} files unused for ${PACKAGE_CACHE_MAX_AGE_DAYS} days`] : []
  }
  catch {
    return []
  }
}

async function clearAppCache(): Promise<string[]> {
  await useStorage('cache').clear()
  clearModelCatalogCache()
  clearVersionCache()
  return ['Nitro cache', 'model catalog', 'release check']
}

// Dangling-only, so tagged images (knecht-sandbox, the pinned release image) survive.
async function pruneHostDocker(): Promise<string[]> {
  const pruned: string[] = []
  const targets: [string, string[]][] = [
    ['dangling images', ['image', 'prune', '-f']],
    ['build cache', ['builder', 'prune', '-f']],
  ]
  for (const [label, args] of targets) {
    try {
      const { stdout } = await execa('docker', args)
      const size = stdout.match(/Total[^:]*:\s*([\d.]+\s*[A-Za-z]+)/)?.[1]
      if (size && !/^0\s*B/.test(size)) pruned.push(`${label}: ${size}`)
    }
    catch {
      // docker unreachable.
    }
  }
  return pruned
}
