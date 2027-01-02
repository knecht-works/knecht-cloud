// The turn in which an agent learned a note.
export const NOTE_ORIGINS = ['dashboard', 'mention', 'workflow'] as const

export const NOTE_MAX = 300
export const MEMORY_MAX = 3000

// A note is one line, however it was typed.
export const noteText = (text: string) => text.replace(/\s+/g, ' ').trim()

export const memoryUsage = (notes: { text: string }[]) =>
  notes.reduce((sum, n) => sum + n.text.length, 0) / MEMORY_MAX
