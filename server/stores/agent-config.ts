import { eq, inArray } from 'drizzle-orm'
import { db, schema } from '#server/db'
import type { AgentConfigRow } from '#server/db/schema'

export type AgentConfigPatch = Partial<Omit<AgentConfigRow, 'id'>>
type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete'>

function updateRow(tx: DbExecutor, patch: AgentConfigPatch): void {
  tx.insert(schema.agentConfig).values({ id: 1 }).onConflictDoNothing().run()
  if (Object.keys(patch).length) tx.update(schema.agentConfig).set(patch).where(eq(schema.agentConfig.id, 1)).run()
}

export function getAgentConfigRow(): AgentConfigRow {
  const existing = db.select().from(schema.agentConfig).where(eq(schema.agentConfig.id, 1)).get()
  if (existing) return existing
  db.insert(schema.agentConfig).values({ id: 1 }).onConflictDoNothing().run()
  return db.select().from(schema.agentConfig).where(eq(schema.agentConfig.id, 1)).get()!
}

export function updateAgentConfigRow(patch: AgentConfigPatch): void {
  updateRow(db, patch)
}

export function listAgentConfigFiles(): Map<string, Buffer> {
  return readFiles(db)
}

function readFiles(tx: DbExecutor): Map<string, Buffer> {
  const rows = tx.select().from(schema.agentConfigFiles).all()
  return new Map(rows.map(r => [r.path, Buffer.from(r.content)]))
}

export function readAgentConfigFile(path: string): Buffer | null {
  const row = db.select({ content: schema.agentConfigFiles.content })
    .from(schema.agentConfigFiles)
    .where(eq(schema.agentConfigFiles.path, path))
    .get()
  return row ? Buffer.from(row.content) : null
}

export function replaceAgentConfigSnapshot(files: Map<string, Buffer>, patch: AgentConfigPatch): void {
  db.transaction((tx) => {
    tx.delete(schema.agentConfigFiles).run()
    for (const [path, content] of files) {
      tx.insert(schema.agentConfigFiles).values({ path, content }).run()
    }
    updateRow(tx, patch)
  })
}

export function mutateAgentConfigFiles<T>(fn: (files: Map<string, Buffer>) => {
  upsert?: [string, Buffer]
  remove?: string[]
  patch?: AgentConfigPatch
  result?: T
}): T | undefined {
  return db.transaction((tx) => {
    const files = readFiles(tx)
    const plan = fn(files)
    if (plan.upsert) {
      const [path, content] = plan.upsert
      tx.insert(schema.agentConfigFiles).values({ path, content }).onConflictDoUpdate({
        target: schema.agentConfigFiles.path,
        set: { content },
      }).run()
    }
    if (plan.remove?.length) {
      tx.delete(schema.agentConfigFiles).where(inArray(schema.agentConfigFiles.path, plan.remove)).run()
    }
    if (plan.patch) updateRow(tx, plan.patch)
    return plan.result
  })
}
