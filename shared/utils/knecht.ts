export const KNECHT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/
export const KNECHT_NAME_RULE = 'Use up to 32 lowercase letters, digits and hyphens, starting with a letter.'

export const KNECHT_NOTE_MAX = 300
export const KNECHT_MEMORY_MAX_BYTES = 16 * 1024

// A note is one line, however it was typed.
export const knechtNoteText = (text: string) => text.replace(/\s+/g, ' ').trim()

export const knechtMemory = (notes: { text: string }[]) => notes.map(n => `- ${n.text}\n`).join('')

export const knechtMemoryUsage = (notes: { text: string }[]) =>
  new TextEncoder().encode(knechtMemory(notes)).length / KNECHT_MEMORY_MAX_BYTES
