import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'

// Knecht's file access inside directories a sandbox writes, too: a link in there must never lead it outside.

const { O_CREAT, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_TRUNC, O_WRONLY } = constants

// Linux reaches the opened file itself through its descriptor, so nobody can swap a link in between.
const HAS_PROC = existsSync('/proc/self/fd')

function missing(e: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')
}

// Null for a missing file and for one outside of `root`. Links within it are followed.
export function readConfined(root: string, path: string): string | null {
  let fd: number
  try {
    fd = openSync(join(root, path), O_RDONLY | O_NONBLOCK)
  }
  catch (e) {
    if (missing(e)) return null
    throw e
  }
  try {
    const file = realpathSync(HAS_PROC ? `/proc/self/fd/${fd}` : join(root, path))
    return file.startsWith(realpathSync(root) + sep) ? readFileSync(fd, 'utf8') : null
  }
  finally {
    closeSync(fd)
  }
}

function withConfinedDir<T>(root: string, path: string, use: (dir: string) => T): T {
  const fds: number[] = []
  let dir = root
  let at = ''
  mkdirSync(root, { recursive: true })
  try {
    for (const name of path.split('/').filter(part => part && part !== '.')) {
      if (name === '..') throw new Error(`${path} leaves ${root}`)
      at = join(at, name)
      const next = join(dir, name)
      if (!lstatSync(next, { throwIfNoEntry: false })) mkdirSync(next)
      try {
        fds.push(openSync(next, O_RDONLY | O_DIRECTORY | O_NOFOLLOW))
      }
      catch (e) {
        throw new Error(`${at} is not a plain directory`, { cause: e })
      }
      dir = HAS_PROC ? `/proc/self/fd/${fds.at(-1)}` : next
    }
    return use(dir)
  }
  finally {
    fds.forEach(fd => closeSync(fd))
  }
}

export function mkdirConfined(root: string, path: string): void {
  withConfinedDir(root, path, () => {})
}

// Opens the file for writing and creates its directories. A link in its place is replaced, not followed.
export function openConfined(root: string, path: string): number {
  return withConfinedDir(root, dirname(path), (dir) => {
    const file = join(dir, path.slice(path.lastIndexOf('/') + 1))
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(file)
    return openSync(file, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_NONBLOCK, 0o644)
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
  withConfinedDir(root, dirname(path), dir => rmSync(join(dir, path.slice(path.lastIndexOf('/') + 1)), { force: true }))
}
