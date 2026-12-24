import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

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
    if (name.endsWith('.partial')) rmSync(join(dir, name), { force: true })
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
