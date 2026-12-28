import { open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Project } from '#server/db/schema'
import { projectUsesPostgres, startDbBaseBuild } from '#server/daemon/db-base'
import { setProjectDump } from '#server/stores/projects'
import { dumpRejection } from '#server/utils/dump'
import { projectDumpDir, replaceFile, sanitizeFilename } from '#server/utils/storage'

async function flushToDisk(path: string): Promise<void> {
  const file = await open(path, 'r+')
  try {
    await file.datasync()
  }
  finally {
    await file.close()
  }
}

/** Fetches a dump and makes it the one of the project. Returns why it was rejected, or null once the import runs. */
export async function importDump(project: Project, name: string, fetch: (path: string) => Promise<boolean>): Promise<string | null> {
  const filePath = join(projectDumpDir(project.id), sanitizeFilename(name))
  // Checked before it takes the name of the dump in use: a rejected one must not replace that one.
  const fetched = `${filePath}.uploaded`
  if (!await fetch(fetched)) return null
  // Otherwise ext4 writes the data out inside the rename that replaces the old dump, and the server stands still.
  await flushToDisk(fetched)
  const rejected = await dumpRejection(fetched, projectUsesPostgres(project))
  if (rejected) {
    await rm(fetched)
    return rejected
  }
  replaceFile(fetched, filePath)
  setProjectDump(project.id, filePath)
  startDbBaseBuild(project.id, true)
  return null
}
