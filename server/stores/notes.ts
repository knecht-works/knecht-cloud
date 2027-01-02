import { and, asc, eq, type SQL } from 'drizzle-orm'
import { createError } from 'h3'
import { z } from 'zod'
import { db, schema } from '#server/db'
import type { KnechtNote } from '#server/db/schema'
import { liveTopics } from '#shared/utils/live-topics'
import { memoryUsage, NOTE_MAX, noteText } from '#shared/utils/memory'
import { zodBadRequest } from '#server/utils/http'
import { emitTopics } from '#server/utils/live'

const { knechtNotes, projectNotes, projects, sessions } = schema

export type NoteSource = Pick<KnechtNote, 'origin' | 'projectId' | 'sessionId'>

export interface Note { id: number, ownerId: number, text: string, origin: KnechtNote['origin'] }

export const WRITTEN_BY_HAND: NoteSource = { origin: null, projectId: null, sessionId: null }

const noteFields = z.object({
  text: z.string()
    .transform(noteText)
    .pipe(z.string()
      .min(1, 'Write something or delete the note.')
      .max(NOTE_MAX, `Use at most ${NOTE_MAX} characters.`)),
})

// The limits hold for what is written. A stored note over them stays valid and only gets a hint.
function checkedFields(fields: unknown, others: Note[], before = ''): { text: string } {
  const result = noteFields.safeParse(fields)
  if (!result.success) zodBadRequest(result.error, 'Invalid note')
  const grows = result.data.text.length > before.length
  if (grows && memoryUsage([...others, result.data]) > 1) {
    throw createError({ statusCode: 400, statusMessage: 'text: The memory is full. Shorten or delete a note first.' })
  }
  return result.data
}

// The notes of a Knecht and those of a project only differ in who owns them.
function memory(notes: typeof knechtNotes | typeof projectNotes, owner: typeof knechtNotes.knechtId | typeof projectNotes.projectId, ownedBy: (id: number) => object) {
  // Drizzle has no type for a query over two tables.
  const table = notes as typeof knechtNotes
  const columns = { id: table.id, ownerId: owner as typeof knechtNotes.knechtId, text: table.text, origin: table.origin }
  const select = (where?: SQL) => db.select(columns).from(table).where(where).orderBy(asc(table.id)).all()
  const list = (ownerId: number) => select(eq(owner, ownerId))
  // The owner comes last: a project owns its notes, whatever their source says.
  const values = (ownerId: number, checked: { text: string }, source?: NoteSource) =>
    ({ ...checked, ...source, ...ownedBy(ownerId) }) as typeof knechtNotes.$inferInsert

  return {
    all: () => select(),
    list,
    // With where each note comes from, as far as that still exists.
    views: (ownerId: number) => db.select({ ...columns, sessionId: sessions.id, projectId: projects.id, projectName: projects.name })
      .from(table)
      .leftJoin(sessions, eq(sessions.id, table.sessionId))
      .leftJoin(projects, eq(projects.id, table.projectId))
      .where(eq(owner, ownerId))
      .orderBy(asc(table.id))
      .all(),
    require(ownerId: number, id: number): Note {
      const [note] = select(and(eq(table.id, id), eq(owner, ownerId)))
      if (!note) throw createError({ statusCode: 404, statusMessage: 'Note not found' })
      return note
    },
    create(ownerId: number, fields: unknown, source = WRITTEN_BY_HAND): Note {
      const note = db.insert(table).values(values(ownerId, checkedFields(fields, list(ownerId)), source)).returning(columns).get()
      emitTopics(liveTopics.notes)
      return note
    },
    // Without a source, the note stays the work of whoever wrote it.
    update({ id, ownerId, text }: Note, fields: unknown, source?: NoteSource): void {
      const others = list(ownerId).filter(n => n.id !== id)
      db.update(table).set({ ...values(ownerId, checkedFields(fields, others, text), source), updatedAt: new Date() }).where(eq(table.id, id)).run()
      emitTopics(liveTopics.notes)
    },
    remove({ id }: Note): void {
      db.delete(table).where(eq(table.id, id)).run()
      emitTopics(liveTopics.notes)
    },
  }
}

export type Memory = ReturnType<typeof memory>

export const knechtMemory = memory(knechtNotes, knechtNotes.knechtId, knechtId => ({ knechtId }))
export const projectMemory = memory(projectNotes, projectNotes.projectId, projectId => ({ projectId }))
