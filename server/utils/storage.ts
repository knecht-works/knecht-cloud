import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { execa } from 'execa'

export function dataDir(): string {
  return resolve(process.env.KNECHT_DATA_DIR || '.data')
}

// Must be mounted at the same path inside and outside the Knecht container:
// the host daemon resolves the checkout bind mount from this path.
export function projectsDir(): string {
  return process.env.KNECHT_PROJECTS || '/data/knecht/projects'
}

// The `run-` prefix names the SESSION id; renaming would orphan existing checkouts.
export function sessionCheckoutDir(sessionId: number): string {
  return join(projectsDir(), `run-${sessionId}`)
}

export function sessionSandboxName(sessionId: number): string {
  return `knecht-run-${sessionId}`
}

export const PACKAGE_CACHE_VOLUME = 'knecht-package-cache'

export function toolsDir(): string {
  return join(dataDir(), 'tools')
}

export function sessionArchiveDir(sessionId: number): string {
  return join(dataDir(), 'archives', `run-${sessionId}`)
}

// Renamed into place, so a half-written archive never looks restorable. Unique per attempt: a tar
// that outlived a daemon restart keeps writing its own file, never the one the retry renames.
export function partialArchive(dir: string, name: string): string {
  return join(dir, `${name}.${randomUUID()}.partial`)
}

export function removePartialArchives(dir: string): void {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.partial')) removeFile(join(dir, name))
  }
}

// A child process: node's own removal of tens of thousands of files keeps every other request waiting.
export async function removeTree(path: string): Promise<void> {
  const result = await execa('rm', ['-rf', '--', path], { reject: false })
  // rm names every file it could not remove, which can be thousands of lines.
  if (result.failed) throw new Error(result.stderr.split('\n')[0] || result.shortMessage)
}

export function removeFile(path: string): void {
  freeLater(path, () => rmSync(path, { force: true }))
}

export function replaceFile(from: string, to: string): void {
  freeLater(to, () => renameSync(from, to))
}

// Freeing a file of a gigabyte takes a while: a second link keeps it until a worker thread drops that one.
function freeLater(path: string, unlink: () => void): void {
  const link = partialArchive(dirname(path), basename(path))
  try {
    linkSync(path, link)
  }
  catch {
    // Nothing there, or a file system without hard links, where the unlink itself frees the file.
  }
  try {
    unlink()
  }
  finally {
    void rm(link, { force: true }).catch(e => console.error(`could not remove ${link}:`, (e as Error).message))
  }
}

export function projectDumpDir(projectId: number): string {
  const dir = join(dataDir(), 'dumps', String(projectId))
  mkdirSync(dir, { recursive: true })
  return dir
}

export function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '') || 'dump'
}

export function projectSharedDir(projectId: number): string {
  return join(dataDir(), 'shared', String(projectId))
}

export function normalizeSharedFolder(path: string): string | null {
  const trimmed = path.trim().replace(/\\/g, '/')
  if (!trimmed || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) return null
  const parts = trimmed.split('/').filter(p => p && p !== '.')
  if (!parts.length || parts.includes('..')) return null
  if (['.git', '.ddev', '.knecht'].includes(parts[0]!)) return null
  return parts.join('/')
}
