import { closeSync, createReadStream, createWriteStream, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip, gunzipSync, gzipSync } from 'node:zlib'
import { dataDir, partialArchive } from '#server/utils/storage'
import type { RunLogChunk } from '#server/utils/live'

export function runLogsDir(): string {
  return join(dataDir(), 'logs')
}

export function runLogPath(runId: number): string {
  return join(runLogsDir(), `${runId}.log`)
}

export function runLogArchivePath(runId: number): string {
  return join(runLogsDir(), `${runId}.log.gz`)
}

function writeAtomicSync(target: string, data: Buffer): void {
  const dir = runLogsDir()
  mkdirSync(dir, { recursive: true })
  const tmp = partialArchive(dir, basename(target))
  writeFileSync(tmp, data)
  renameSync(tmp, target)
}

export function writeRunLogFile(runId: number, text: string, { compress = false } = {}): void {
  if (!text) return
  const plain = runLogPath(runId)
  const gz = runLogArchivePath(runId)
  if (existsSync(plain) || existsSync(gz)) return
  const data = Buffer.from(text, 'utf8')
  writeAtomicSync(compress ? gz : plain, compress ? gzipSync(data) : data)
}

export function appendRunLogFile(runId: number, text: string): number {
  const buf = Buffer.from(text, 'utf8')
  if (!buf.length) return readRunLogBytes(runId)

  const dir = runLogsDir()
  mkdirSync(dir, { recursive: true })
  const plain = runLogPath(runId)
  const gz = runLogArchivePath(runId)
  if (!existsSync(plain) && existsSync(gz)) {
    writeAtomicSync(plain, gunzipSync(readFileSync(gz)))
    rmSync(gz, { force: true })
  }

  const fd = openSync(plain, 'a')
  try {
    writeSync(fd, buf)
    return fstatSync(fd).size
  }
  finally {
    closeSync(fd)
  }
}

function isMissing(e: unknown): boolean {
  return (e as NodeJS.ErrnoException).code === 'ENOENT'
}

export function readRunLogBytes(runId: number): number {
  const stat = statSync(runLogPath(runId), { throwIfNoEntry: false })
  if (stat) return stat.size
  try {
    const fd = openSync(runLogArchivePath(runId), 'r')
    try {
      const size = fstatSync(fd).size
      if (size < 18) return 0
      // Single-member gzip stores the uncompressed byte count (mod 2^32) in its 4-byte ISIZE trailer.
      const tail = Buffer.allocUnsafe(4)
      return readSync(fd, tail, 0, 4, size - 4) === 4 ? tail.readUInt32LE(0) : 0
    }
    finally {
      closeSync(fd)
    }
  }
  catch (e) {
    if (isMissing(e)) return 0
    throw e
  }
}

export function readRunLogSlice(runId: number, fromByte: number, toByte?: number): RunLogChunk {
  try {
    const fd = openSync(runLogPath(runId), 'r')
    try {
      const end = fstatSync(fd).size
      const start = Math.max(0, Math.min(fromByte, end))
      const stop = toByte === undefined ? end : Math.max(start, Math.min(toByte, end))
      const len = stop - start
      if (len === 0) return { text: '', end }
      const buf = Buffer.allocUnsafe(len)
      let read = 0
      while (read < len) {
        const n = readSync(fd, buf, read, len - read, start + read)
        if (n === 0) break
        read += n
      }
      return { text: buf.subarray(0, read).toString('utf8'), end }
    }
    finally {
      closeSync(fd)
    }
  }
  catch (e) {
    if (!isMissing(e)) throw e
  }

  try {
    const raw = gunzipSync(readFileSync(runLogArchivePath(runId)))
    const end = raw.length
    const start = Math.max(0, Math.min(fromByte, end))
    const stop = toByte === undefined ? end : Math.max(start, Math.min(toByte, end))
    return { text: raw.subarray(start, stop).toString('utf8'), end }
  }
  catch (e) {
    if (isMissing(e)) return { text: '', end: 0 }
    throw e
  }
}

export async function archiveRunLogs(runIds: number[]): Promise<void> {
  const dir = runLogsDir()
  for (const runId of runIds) {
    const plain = runLogPath(runId)
    if (!existsSync(plain)) continue
    let tmp: string | undefined
    try {
      tmp = partialArchive(dir, `${runId}.log.gz`)
      await pipeline(createReadStream(plain), createGzip(), createWriteStream(tmp))
      await rename(tmp, runLogArchivePath(runId))
      tmp = undefined
      await rm(plain, { force: true })
    }
    catch (e) {
      if (tmp) await rm(tmp, { force: true }).catch(() => {})
      if (!isMissing(e)) throw e
    }
  }
}

export function removeRunLogs(runIds: number[]): void {
  for (const runId of runIds) {
    rmSync(runLogPath(runId), { force: true })
    rmSync(runLogArchivePath(runId), { force: true })
  }
}
