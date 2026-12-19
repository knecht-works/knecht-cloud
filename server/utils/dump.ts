import { open } from 'node:fs/promises'
import { constants, gunzipSync } from 'node:zlib'
import { openPromise as openZip, type Entry, type ZipFile } from 'yauzl'

export type DumpFormat = 'sql' | 'gzip' | 'zip'

const ACCEPTED = 'Upload a plain SQL dump as .sql, .sql.gz or .zip.'
const HEAD_BYTES = 4096
// Enough compressed input to inflate the first kilobytes of any dump.
const GZIP_HEAD_BYTES = 64 * 1024

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await open(file)
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(bytes), 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  }
  finally {
    await handle.close()
  }
}

// By content: a file name says what the dump was called, not what it holds.
export async function dumpFormat(file: string): Promise<DumpFormat> {
  const magic = await readHead(file, 4)
  if (magic[0] === 0x1f && magic[1] === 0x8b) return 'gzip'
  if (magic.toString('latin1') === 'PK\x03\x04') return 'zip'
  return 'sql'
}

export function zipSqlEntry(zip: ZipFile): Promise<Entry> {
  return new Promise((resolve, reject) => {
    zip.on('entry', (entry: Entry) => {
      if (/\.sql$/i.test(entry.fileName) && !entry.fileName.startsWith('__MACOSX/')) resolve(entry)
      else zip.readEntry()
    })
    zip.on('end', () => reject(new Error('The zip file holds no .sql dump.')))
    zip.on('error', reject)
    zip.readEntry()
  })
}

async function zipSqlHead(file: string): Promise<Buffer> {
  const zip = await openZip(file, { lazyEntries: true })
  try {
    const stream = await zip.openReadStreamPromise(await zipSqlEntry(zip))
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      chunks.push(chunk)
      size += chunk.length
      if (size >= HEAD_BYTES) break
    }
    return Buffer.concat(chunks).subarray(0, HEAD_BYTES)
  }
  finally {
    zip.close()
  }
}

async function sqlHead(file: string): Promise<Buffer> {
  const format = await dumpFormat(file)
  if (format === 'zip') return zipSqlHead(file)
  if (format === 'sql') return readHead(file, HEAD_BYTES)
  const packed = await readHead(file, GZIP_HEAD_BYTES)
  try {
    // Z_SYNC_FLUSH returns what the cut-off input inflates to instead of failing on the missing end.
    return gunzipSync(packed, { finishFlush: constants.Z_SYNC_FLUSH }).subarray(0, HEAD_BYTES)
  }
  catch (e) {
    throw new Error(`The gzip file cannot be read: ${(e as Error).message}`, { cause: e })
  }
}

function headRejection(head: Buffer, postgres: boolean): string | null {
  if (!head.length) return `The dump is empty. ${ACCEPTED}`
  if (head.subarray(0, 5).toString('latin1') === 'PGDMP') {
    return 'This is a PostgreSQL dump in the custom format (pg_dump -Fc). Export it as plain SQL: pg_dump without -F, or pg_restore -f dump.sql.'
  }
  const bom = head.length >= 2 ? head.readUInt16BE(0) : 0
  if (bom === 0xfffe || bom === 0xfeff) {
    return 'The dump is encoded as UTF-16 (PowerShell writes that with ">"), which the database cannot read. Export it as UTF-8.'
  }
  if (head.includes(0)) return `This file is not a plain SQL dump. ${ACCEPTED}`
  const text = head.toString('latin1')
  const dumpOf = /^-- PostgreSQL database (cluster )?dump/m.test(text)
    ? 'PostgreSQL'
    : /^-- (MySQL|MariaDB) dump |^\/\*M?!\d{5,6}/m.test(text) ? 'MySQL or MariaDB' : null
  const wanted = postgres ? 'PostgreSQL' : 'MySQL or MariaDB'
  return dumpOf && dumpOf !== wanted ? `This is a ${dumpOf} dump, but the project's database is ${wanted}.` : null
}

// Only what the first kilobytes show: what the database rejects later, the import reports itself.
export async function dumpRejection(file: string, postgres: boolean): Promise<string | null> {
  let head: Buffer
  try {
    head = await sqlHead(file)
  }
  catch (e) {
    return (e as Error).message
  }
  return headRejection(head, postgres)
}
