import { statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Project } from '#server/db/schema'
import type { DumpTables } from '#shared/utils/dump-tables'
import { projectUsesPostgres, type DumpFile } from '#server/daemon/db-base'
import { scanDump, type DumpScan } from '#server/utils/dump-scan'
import { classifyTables } from '#server/utils/dump-tables'
import { projectDumpDir } from '#server/utils/storage'

const scans = new Map<number, { key: string, scan: DumpScan }>()

export function currentDumpFile(project: Project): (DumpFile & { size: number }) | null {
  if (!project.dbDumpPath) return null
  const name = basename(project.dbDumpPath)
  const path = join(projectDumpDir(project.id), name)
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) return null
  return { path, name, size: stat.size }
}

export async function currentDumpTables(project: Project): Promise<{ name: string, size: number, tables: DumpTables } | null> {
  const dump = currentDumpFile(project)
  if (!dump) return null
  const stat = statSync(dump.path)
  const key = `${dump.path}:${stat.mtimeMs}:${stat.size}`
  const cached = scans.get(project.id)
  const scan = cached?.key === key
    ? cached.scan
    : await scanDump(dump.path, projectUsesPostgres(project) ? 'postgres' : 'mysql')
  if (cached?.key !== key) scans.set(project.id, { key, scan })
  return { name: dump.name, size: dump.size, tables: classifyTables(scan) }
}
