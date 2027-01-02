import type { Note } from '~/composables/useNotes'

export const NOTE_ORIGIN_LABELS: Record<NonNullable<Note['origin']>, string> = { dashboard: 'a chat', mention: 'a comment', workflow: 'a workflow' }

// Where an agent learned a note, empty for one that a person wrote.
export function noteSource({ origin, projectName }: Pick<Note, 'origin' | 'projectName'>): string {
  return origin ? `Learned in ${NOTE_ORIGIN_LABELS[origin]}${projectName ? `, ${projectName}` : ''}` : ''
}
