import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database, { type RunResult } from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core'
import * as schema from '#server/db/schema'

const dbPath = process.env.KNECHT_DB_PATH || '.data/knecht.db'
mkdirSync(dirname(dbPath), { recursive: true })

const sqlite = new Database(dbPath)
sqlite.pragma('journal_mode = WAL')
// No fsync per commit: every log chunk is one. A power loss can drop the last commits, never corrupt the file.
sqlite.pragma('synchronous = NORMAL')
sqlite.pragma(`journal_size_limit = ${64 * 1024 * 1024}`)

export const db = drizzle(sqlite, { schema })
export type Executor = BaseSQLiteDatabase<'sync', RunResult, typeof schema>
export { schema }
