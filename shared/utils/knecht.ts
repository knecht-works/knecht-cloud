export const KNECHT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/
export const KNECHT_NAME_RULE = 'Use up to 32 lowercase letters, digits and hyphens, starting with a letter.'

export const KNECHT_NOTE_MAX = 300
export const KNECHT_MEMORY_MAX = 3000

// A note is one line, however it was typed.
export const knechtNoteText = (text: string) => text.replace(/\s+/g, ' ').trim()

export const knechtMemoryUsage = (notes: { text: string }[]) =>
  notes.reduce((sum, n) => sum + n.text.length, 0) / KNECHT_MEMORY_MAX
