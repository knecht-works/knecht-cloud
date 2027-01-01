import { and, desc, eq, isNotNull, lte } from 'drizzle-orm'
import { createError } from 'h3'
import { db, schema, type Executor } from '#server/db'
import type { NewTrigger, Trigger, TriggerRow } from '#server/db/schema'
import { liveTopics } from '#shared/utils/live-topics'
import { emitTopics } from '#server/utils/live'

// The one place a row becomes a Trigger. Every write checks the config against the schema of its
// source (validTrigger), and the data migrations brought older rows into that shape.
function typed(row: TriggerRow): Trigger {
  return row as Trigger
}

export function requireTrigger(id: number): Trigger {
  const trigger = db.select().from(schema.triggers).where(eq(schema.triggers.id, id)).get()
  if (!trigger) throw createError({ statusCode: 404, statusMessage: 'Trigger not found' })
  return typed(trigger)
}

export function listTriggers(): Trigger[] {
  return db.select().from(schema.triggers).orderBy(desc(schema.triggers.id)).all().map(typed)
}

export function listActiveTriggers<S extends Trigger['source']>(source: S, integration: Trigger['integration'] = null): Extract<Trigger, { source: S }>[] {
  return db.select().from(schema.triggers)
    .where(and(
      eq(schema.triggers.source, source),
      integration ? eq(schema.triggers.integration, integration) : undefined,
      eq(schema.triggers.active, true),
    ))
    .all()
    .map(typed)
    .filter((t): t is Extract<Trigger, { source: S }> => t.source === source)
}

export function listDueScheduleTriggers(now: Date): Trigger[] {
  return db.select().from(schema.triggers)
    .where(and(
      eq(schema.triggers.source, 'schedule'),
      eq(schema.triggers.active, true),
      isNotNull(schema.triggers.nextFireAt),
      lte(schema.triggers.nextFireAt, now),
    ))
    .all()
    .map(typed)
}

export function createTrigger(values: NewTrigger): Trigger {
  const trigger = db.insert(schema.triggers).values(values).returning().get()
  emitTopics(liveTopics.triggers)
  return typed(trigger)
}

export function updateTrigger(id: number, patch: Partial<NewTrigger>): Trigger | undefined {
  const trigger = db.update(schema.triggers).set(patch).where(eq(schema.triggers.id, id)).returning().get()
  emitTopics(liveTopics.triggers)
  return trigger && typed(trigger)
}

export function setTriggerNextFire(id: number, nextFireAt: Date | null): void {
  db.update(schema.triggers).set({ nextFireAt }).where(eq(schema.triggers.id, id)).run()
  emitTopics(liveTopics.triggers)
}

export function recordTriggerFired(t: TriggerRow): void {
  db.update(schema.triggers)
    .set({ lastFiredAt: new Date(), firedCount: t.firedCount + 1, updatedAt: new Date() })
    .where(eq(schema.triggers.id, t.id))
    .run()
  emitTopics(liveTopics.triggers)
}

export function deleteTrigger(id: number): void {
  db.delete(schema.triggers).where(eq(schema.triggers.id, id)).run()
  emitTopics(liveTopics.triggers)
}

export function deleteWorkflowTriggers(workflowId: number, tx: Executor = db): number {
  emitTopics(liveTopics.triggers)
  return tx.delete(schema.triggers).where(eq(schema.triggers.workflowId, workflowId)).run().changes
}

export function removeProjectFromTriggers(projectId: number, tx: Executor = db): void {
  for (const t of tx.select().from(schema.triggers).all()) {
    if (!t.projectIds.includes(projectId)) continue
    tx.update(schema.triggers)
      .set({ projectIds: t.projectIds.filter(p => p !== projectId) })
      .where(eq(schema.triggers.id, t.id))
      .run()
  }
  emitTopics(liveTopics.triggers)
}
