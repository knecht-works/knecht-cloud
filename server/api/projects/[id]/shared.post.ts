import { createWriteStream, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { openPromise as openZip, type Entry, type ZipFile } from 'yauzl'
import { rebootEnv } from '#server/daemon/envs'
import { sessionHasActiveWork } from '#server/utils/sessions'
import { mountPresent, WEB_PROJECT_DIR } from '#server/daemon/sandbox'
import { sessionContainer } from '#server/daemon/session-sandbox'
import { workspaceRunning } from '#server/daemon/workspace'
import { requireProject } from '#server/stores/projects'
import { listSessionsInEnvState } from '#server/stores/sessions'
import { dataDir, normalizeSharedFolder, projectSharedDir, sanitizeFilename } from '#server/utils/storage'
import { receiveUpload } from '#server/utils/upload'
import { defineEventHandler, getQuery, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { projectEnv } from '#shared/utils/env-spec'

function sharedEntryPath(entry: Entry): string | null {
  if (entry.fileName.endsWith('/')) return null
  const path = normalizeSharedFolder(entry.fileName)
  if (path === null || path.startsWith('__MACOSX/') || path.endsWith('.DS_Store')) return null
  return path
}

async function forEachZipEntry(zip: ZipFile, onEntry: (entry: Entry) => Promise<void> | void): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: Entry) => {
      Promise.resolve(onEntry(entry)).then(() => zip.readEntry(), reject)
    })
    zip.on('end', () => resolve())
    zip.on('error', reject)
    zip.readEntry()
  })
}

async function unpackSharedZip(zipPath: string, dir: string): Promise<number> {
  const paths: string[] = []
  let scanZip: ZipFile
  try {
    scanZip = await openZip(zipPath, { lazyEntries: true, autoClose: false })
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Not a readable zip file' })
  }
  try {
    await forEachZipEntry(scanZip, (entry) => {
      const path = sharedEntryPath(entry)
      if (path !== null) paths.push(path)
    })
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Not a readable zip file' })
  }
  finally {
    scanZip.close()
  }

  const tops = new Set(paths.map(p => p.split('/')[0]))
  const strip = tops.size === 1 && paths.every(p => p.includes('/'))

  let written = 0
  const extractZip = await openZip(zipPath, { lazyEntries: true, autoClose: false })
  try {
    await forEachZipEntry(extractZip, async (entry) => {
      const path = sharedEntryPath(entry)
      if (path === null) return
      const rel = strip ? path.split('/').slice(1).join('/') : path
      if (!rel) return
      const dest = join(dir, rel)
      mkdirSync(dirname(dest), { recursive: true })
      const stream = await extractZip.openReadStreamPromise(entry)
      await pipeline(stream, createWriteStream(dest))
      written++
    })
  }
  finally {
    extractZip.close()
  }
  return written
}

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  const project = requireProject(id)

  const path = getQuery(event).path
  const target = normalizeSharedFolder(typeof path === 'string' ? path : '')
  if (!target) {
    throw createError({ statusCode: 400, statusMessage: 'Zip file and target folder required' })
  }
  if (!projectEnv(project).sharedFolders.value.includes(target)) {
    throw createError({ statusCode: 400, statusMessage: 'Folder is not configured as shared' })
  }

  const zipPath = join(dataDir(), 'uploads', `${id}-${sanitizeFilename(target)}.zip`)
  if (!await receiveUpload(event, zipPath)) return null
  const dir = join(projectSharedDir(id), target)
  let written: number
  try {
    written = await unpackSharedZip(zipPath, dir)
  }
  finally {
    await rm(zipPath, { force: true })
  }

  // The bind mount is declared at boot, so envs that were up before the folder existed lack it.
  // Not while work is executing: recreating the web container would kill it.
  const upSessions = listSessionsInEnvState('up', { projectId: id })
  await Promise.all(upSessions.map(async (session) => {
    if (sessionHasActiveWork(session.id)) return
    // A workspace reads its mounts when it next starts.
    if (session.tier === 'code' && !await workspaceRunning(session.id)) return
    if (await mountPresent(sessionContainer(session.id), `${WEB_PROJECT_DIR}/${target}`)) return
    await rebootEnv(session.id).catch(() => {})
  }))

  return { folder: target, files: written }
})
