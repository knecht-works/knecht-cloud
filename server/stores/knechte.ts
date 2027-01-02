import { asc, eq } from 'drizzle-orm'
import { createError } from 'h3'
import { db, schema } from '#server/db'
import type { Knecht, NewKnecht } from '#server/db/schema'
import { liveTopics } from '#shared/utils/live-topics'
import { emitTopics } from '#server/utils/live'

export function listKnechte(): Knecht[] {
  return db.select().from(schema.knechte).orderBy(asc(schema.knechte.name)).all()
}

export function requireKnecht(id: number): Knecht {
  const knecht = db.select().from(schema.knechte).where(eq(schema.knechte.id, id)).get()
  if (!knecht) throw createError({ statusCode: 404, statusMessage: 'Knecht not found' })
  return knecht
}

export function getKnechtByName(name: string): Knecht | undefined {
  return db.select().from(schema.knechte).where(eq(schema.knechte.name, name)).get()
}

export function createKnecht(values: NewKnecht): Knecht {
  const knecht = db.insert(schema.knechte).values(values).returning().get()
  emitTopics(liveTopics.knechte)
  return knecht
}

export function updateKnecht(id: number, values: Partial<NewKnecht>, updateCalls?: () => void): Knecht {
  const knecht = db.transaction(() => {
    updateCalls?.()
    return db.update(schema.knechte)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(schema.knechte.id, id))
      .returning()
      .get()
  })
  emitTopics(liveTopics.knechte)
  return knecht!
}

export function deleteKnecht(id: number): void {
  db.transaction(() => {
    db.delete(schema.knechtNotes).where(eq(schema.knechtNotes.knechtId, id)).run()
    db.delete(schema.knechte).where(eq(schema.knechte.id, id)).run()
  })
  emitTopics(liveTopics.knechte)
}
