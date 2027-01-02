import { randomUUID } from 'node:crypto'
import { close, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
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

// Where the project memory was before it became notes.
export function projectMemoryDir(projectId: number): string {
  return join(dataDir(), 'memory', String(projectId))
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
  const remove = () => execa('rm', ['-rf', '--', path], { reject: false })
  let result = await remove()
  if (result.failed) {
    await unlockTree(path)
    result = await remove()
  }
  // rm names every file it could not remove, which can be thousands of lines.
  if (result.failed) throw new Error(result.stderr.split('\n')[0] || result.shortMessage)
}

// Drupal write-protects its settings folder, and then not even the owner can remove or replace a file in it.
// Folders only and never through a link: one in a checkout can point anywhere.
export function unlockCommand(path: string): string[] {
  return ['find', path, '-type', 'd', '!', '-perm', '-u=rwx', '-exec', 'chmod', 'u+rwx', '{}', ';']
}

export async function unlockTree(path: string): Promise<void> {
  const [find, ...args] = unlockCommand(path)
  await execa(find!, args, { reject: false })
}

export function removeFile(path: string): void {
  freeLater(path, () => rmSync(path, { force: true }))
}

export function replaceFile(from: string, to: string): void {
  freeLater(to, () => renameSync(from, to))
}

// Freeing a file of a gigabyte takes a while: held open, it is only freed by the close, on a worker thread.
function freeLater(path: string, unlink: () => void): void {
  let old: number | undefined
  try {
    old = openSync(path, 'r')
  }
  catch {
    // Missing or unreadable: the unlink decides.
  }
  try {
    unlink()
  }
  finally {
    if (old !== undefined) close(old, () => {})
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
  // It ends up in a compose volume, where `:` separates and `$` reads the host's environment.
  if (/[:$\p{Cc}]/u.test(trimmed)) return null
  if (!trimmed || trimmed.startsWith('/')) return null
  const parts = trimmed.split('/').filter(p => p && p !== '.')
  if (!parts.length || parts.includes('..')) return null
  if (['.git', '.ddev', '.knecht'].includes(parts[0]!)) return null
  return parts.join('/')
}
