import { and, asc, eq, getTableColumns } from 'drizzle-orm'
import { createError } from 'h3'
import { z } from 'zod'
import { db, schema } from '#server/db'
import type { KnechtNote } from '#server/db/schema'
import { liveTopics } from '#shared/utils/live-topics'
import { KNECHT_NOTE_MAX, knechtMemoryUsage, knechtNoteText } from '#shared/utils/knecht'
import { zodBadRequest } from '#server/utils/http'
import { emitTopics } from '#server/utils/live'

const { knechtNotes, projects, sessions } = schema

export type KnechtNoteSource = Pick<KnechtNote, 'origin' | 'projectId' | 'sessionId'>

export const WRITTEN_BY_HAND: KnechtNoteSource = { origin: null, projectId: null, sessionId: null }

const noteFields = z.object({
  text: z.string()
    .transform(knechtNoteText)
    .pipe(z.string()
      .min(1, 'Write something or delete the note.')
      .max(KNECHT_NOTE_MAX, `Use at most ${KNECHT_NOTE_MAX} characters.`)),
})

// Every write goes through here, so no stored note is one that its editor would refuse.
function checkedFields(fields: unknown, knechtId: number, noteId?: number): { text: string } {
  const result = noteFields.safeParse(fields)
  if (!result.success) zodBadRequest(result.error, 'Invalid note')
  const others = listKnechtNotes(knechtId).filter(n => n.id !== noteId)
  if (knechtMemoryUsage([...others, result.data]) > 1) {
    throw createError({ statusCode: 400, statusMessage: 'text: The memory is full. Shorten or delete a note first.' })
  }
  return result.data
}

export function listAllKnechtNotes(): KnechtNote[] {
  return db.select().from(knechtNotes).orderBy(asc(knechtNotes.id)).all()
}

export function listKnechtNotes(knechtId: number): KnechtNote[] {
  return db.select().from(knechtNotes).where(eq(knechtNotes.knechtId, knechtId)).orderBy(asc(knechtNotes.id)).all()
}

// With where each note comes from, as far as that still exists.
export function listKnechtNoteViews(knechtId: number) {
  return db.select({ ...getTableColumns(knechtNotes), sessionId: sessions.id, projectId: projects.id, projectName: projects.name })
    .from(knechtNotes)
    .leftJoin(sessions, eq(sessions.id, knechtNotes.sessionId))
    .leftJoin(projects, eq(projects.id, knechtNotes.projectId))
    .where(eq(knechtNotes.knechtId, knechtId))
    .orderBy(asc(knechtNotes.id))
    .all()
}

export function requireKnechtNote(knechtId: number, id: number): KnechtNote {
  const note = db.select().from(knechtNotes).where(and(eq(knechtNotes.id, id), eq(knechtNotes.knechtId, knechtId))).get()
  if (!note) throw createError({ statusCode: 404, statusMessage: 'Note not found' })
  return note
}

export function createKnechtNote(knechtId: number, fields: unknown, source = WRITTEN_BY_HAND): KnechtNote {
  const note = db.insert(knechtNotes).values({ knechtId, ...checkedFields(fields, knechtId), ...source }).returning().get()
  emitTopics(liveTopics.knechtNotes)
  return note
}

// Without a source, the note stays the work of whoever wrote it.
export function updateKnechtNote({ id, knechtId }: KnechtNote, fields: unknown, source?: KnechtNoteSource): void {
  db.update(knechtNotes).set({ ...checkedFields(fields, knechtId, id), ...source, updatedAt: new Date() }).where(eq(knechtNotes.id, id)).run()
  emitTopics(liveTopics.knechtNotes)
}

export function deleteKnechtNote({ id }: KnechtNote): void {
  db.delete(knechtNotes).where(eq(knechtNotes.id, id)).run()
  emitTopics(liveTopics.knechtNotes)
}
