import '../helpers/test-env'

const { migrate } = await import('drizzle-orm/better-sqlite3/migrator')
const { sql } = await import('drizzle-orm')
const { db } = await import('#server/db')
migrate(db, { migrationsFolder: 'server/db/migrations' })

// Fixed limits: the automatic ones depend on the memory of the machine the tests run on.
db.run(sql`INSERT INTO settings (id, max_concurrent_runs, max_running_previews) VALUES (1, 2, 100)`)

// Session ids far away from run ids: code that keys an env by the wrong id
// must fail loudly instead of passing by coincidence.
db.run(sql`INSERT INTO sqlite_sequence (name, seq) VALUES ('sessions', 1000)`)
