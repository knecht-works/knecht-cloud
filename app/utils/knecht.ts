import type { KnechtNote } from '~/composables/useKnechtNotes'

export const KNECHT_NOTE_ORIGINS = { dashboard: 'a chat', mention: 'a comment', workflow: 'a workflow' }

// Where an agent learned a note, empty for one that a person wrote.
export function knechtNoteSource({ origin, projectName }: Pick<KnechtNote, 'origin' | 'projectName'>): string {
  return origin ? `Learned in ${KNECHT_NOTE_ORIGINS[origin]}${projectName ? `, ${projectName}` : ''}` : ''
}
