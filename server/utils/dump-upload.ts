import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Project } from '#server/db/schema'
import type { DumpTables, DumpUpload } from '#shared/utils/dump-tables'
import { projectUsesPostgres, type WaitingDump } from '#server/daemon/db-base'
import { projectChanged } from '#server/stores/projects'
import { scanDump, type DumpScan } from '#server/utils/dump-scan'
import { classifyTables } from '#server/utils/dump-tables'
import { dataDir, projectDumpDir } from '#server/utils/storage'

// A leading dot never survives sanitizeFilename, so no upload can take this name.
const SCAN_FILE = '.tables.json'

const reading = new Map<number, AbortController>()
const scans = new Map<number, DumpScan>()
const currentScans = new Map<number, { key: string, scan: DumpScan }>()

// A folder of its own: the garbage collection only removes loose files next to the dump in use.
function waitingDir(projectId: number): string {
  return join(dataDir(), 'dumps', String(projectId), 'waiting')
}

export function waitingUpload(projectId: number): WaitingDump & { size: number } | null {
  const dir = waitingDir(projectId)
  const name = existsSync(dir) ? readdirSync(dir).find(entry => entry !== SCAN_FILE) : undefined
  if (!name) return null
  const path = join(dir, name)
  return { path, name, size: statSync(path).size }
}

function forget(projectId: number): void {
  reading.get(projectId)?.abort()
  reading.delete(projectId)
  scans.delete(projectId)
}

export function keepUpload(project: Project, file: string, name: string): void {
  forget(project.id)
  const dir = waitingDir(project.id)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  renameSync(file, join(dir, name))
  read(project)
}

export function discardUpload(projectId: number): void {
  forget(projectId)
  rmSync(waitingDir(projectId), { recursive: true, force: true })
}

function storedScan(projectId: number): DumpScan | null {
  const known = scans.get(projectId)
  if (known) return known
  try {
    const scan = JSON.parse(readFileSync(join(waitingDir(projectId), SCAN_FILE), 'utf8')) as DumpScan
    scans.set(projectId, scan)
    return scan
  }
  catch {
    return null
  }
}

function read(project: Project): void {
  const upload = waitingUpload(project.id)
  if (!upload || reading.has(project.id)) return
  const abort = new AbortController()
  reading.set(project.id, abort)
  void scanDump(upload.path, projectUsesPostgres(project) ? 'postgres' : 'mysql', abort.signal).then((scan) => {
    if (abort.signal.aborted) return
    // Kept in memory first: a scan that cannot be written must not start over with every look at the project.
    scans.set(project.id, scan)
    reading.delete(project.id)
    try {
      writeFileSync(join(waitingDir(project.id), SCAN_FILE), JSON.stringify(scan))
    }
    catch {
      // Read again after a restart.
    }
    projectChanged(project.id)
  })
}

/** Starts reading a waiting upload whose tables are not known, as after a restart of Knecht. */
export function uploadState(project: Project): DumpUpload | null {
  const upload = waitingUpload(project.id)
  if (!upload) return null
  const scanned = !!storedScan(project.id)
  if (!scanned) read(project)
  return { name: upload.name, size: upload.size, reading: !scanned }
}

export function uploadTables(project: Project): DumpTables | null {
  const scan = storedScan(project.id)
  return scan && classifyTables(project.framework, scan)
}

export function currentDumpFile(project: Project): (WaitingDump & { size: number }) | null {
  if (!project.dbDumpPath) return null
  const name = basename(project.dbDumpPath)
  const path = join(projectDumpDir(project.id), name)
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) return null
  return { path, name, size: stat.size, current: true }
}

export async function currentDumpTables(project: Project): Promise<{ name: string, size: number, tables: DumpTables } | null> {
  const dump = currentDumpFile(project)
  if (!dump) return null
  const stat = statSync(dump.path)
  const key = `${dump.path}:${stat.mtimeMs}:${stat.size}`
  const cached = currentScans.get(project.id)
  const scan = cached?.key === key
    ? cached.scan
    : await scanDump(dump.path, projectUsesPostgres(project) ? 'postgres' : 'mysql')
  if (cached?.key !== key) currentScans.set(project.id, { key, scan })
  return { name: dump.name, size: dump.size, tables: classifyTables(project.framework, scan) }
}
