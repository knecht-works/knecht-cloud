import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'

// Knecht's only way to the files in a checkout or a persistent folder, which a session writes, too.
// Links are followed as long as they stay inside of `root`.

const { O_CREAT, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_TRUNC, O_WRONLY } = constants

const MAX_BYTES = 16 * 1024 * 1024

// Linux reaches an open file through its descriptor, so what was checked is what gets used.
const HAS_PROC = existsSync('/proc/self/fd')

function isMissing(e: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')
}

function withOpen<T>(root: string, path: string, flags: number, use: (fd: number, at: string) => T): T | null {
  let fd: number
  try {
    fd = openSync(path, flags | O_NONBLOCK)
  }
  catch (e) {
    if (isMissing(e)) return null
    throw e
  }
  try {
    const at = HAS_PROC ? `/proc/self/fd/${fd}` : path
    const real = HAS_PROC ? readlinkSync(at) : realpathSync(at)
    const realRoot = realpathSync(root)
    return real === realRoot || real.startsWith(realRoot + sep) ? use(fd, at) : null
  }
  finally {
    closeSync(fd)
  }
}

// Null when it does not exist, or lies outside of `root`. Anything but a regular file throws, as it is not missing.
export function readConfined(root: string, path: string, maxBytes = MAX_BYTES): Buffer | null {
  return withOpen(root, join(root, path), O_RDONLY, (fd) => {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error(`${path} is not a regular file`)
    if (stat.size > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`)
    const content = Buffer.alloc(stat.size)
    return content.subarray(0, readSync(fd, content))
  })
}

export interface ConfinedEntry { name: string, isDirectory: boolean, isFile: boolean }

// Empty for a folder that does not exist inside of `root`. A link is listed as neither a file nor a directory.
export function listConfined(root: string, path: string): ConfinedEntry[] {
  return withOpen(root, join(root, path), O_RDONLY | O_DIRECTORY, (_, at) =>
    readdirSync(at, { withFileTypes: true })
      .map(entry => ({ name: entry.name, isDirectory: entry.isDirectory(), isFile: entry.isFile() }))
      .sort((a, b) => a.name < b.name ? -1 : 1)) ?? []
}

function withDir<T>(root: string, path: string, use: (dir: string) => T): T {
  const parts = path.split('/').filter(part => part && part !== '.')
  if (parts.includes('..')) throw new Error(`${path} leaves ${root}`)
  const walk = (dir: string, [next, ...rest]: string[]): { value: T } | null => {
    if (!next) return { value: use(dir) }
    try {
      mkdirSync(join(dir, next))
    }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    return withOpen(root, join(dir, next), O_RDONLY | O_DIRECTORY, (_, at) => walk(at, rest))
  }
  mkdirSync(root, { recursive: true })
  const done = walk(root, parts)
  if (!done) throw new Error(`${path} is not a folder inside of ${root}`)
  return done.value
}

export function mkdirConfined(root: string, path: string): void {
  withDir(root, path, () => {})
}

// Whether the path leads to something inside of `root`. Where nothing is yet, a folder gets created.
export function ensureConfined(root: string, path: string): boolean {
  try {
    if (!existsSync(join(root, path))) mkdirConfined(root, path)
    return realpathSync(join(root, path)).startsWith(realpathSync(root) + sep)
  }
  catch {
    return false
  }
}

// Creates the folders above the file. A link in the place of the file is replaced.
export function openConfined(root: string, path: string): number {
  return withDir(root, dirname(path), (dir) => {
    const file = join(dir, basename(path))
    const open = () => openSync(file, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_NONBLOCK, 0o644)
    try {
      return open()
    }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ELOOP') throw e
      rmSync(file)
      return open()
    }
  })
}

export function writeConfined(root: string, path: string, text: string): void {
  const fd = openConfined(root, path)
  try {
    writeFileSync(fd, text)
  }
  finally {
    closeSync(fd)
  }
}

export function removeConfined(root: string, path: string): void {
  if (!listConfined(root, dirname(path)).some(entry => entry.name === basename(path))) return
  withDir(root, dirname(path), dir => rmSync(join(dir, basename(path)), { force: true }))
}
