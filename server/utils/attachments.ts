import { mkdirSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Attachment } from '#server/db/schema'
import { dataDir, sanitizeFilename } from '#server/utils/storage'

export const MAX_ATTACHMENTS = 10
export const MAX_ATTACHMENTS_BYTES = 100 * 1024 * 1024
export const SANDBOX_ATTACHMENTS_DIR = '/tmp/knecht-attachments'

export function followupAttachmentsDir(followupId: number): string {
  return join(dataDir(), 'attachments', String(followupId))
}

export function sandboxAttachmentPath(followupId: number, name: string): string {
  return `${SANDBOX_ATTACHMENTS_DIR}/${followupId}/${name}`
}

// Names are sanitized and made unique so two "screenshot.png" never overwrite each other.
export async function saveAttachments(followupId: number, files: File[]): Promise<Attachment[]> {
  if (!files.length) return []
  const dir = followupAttachmentsDir(followupId)
  mkdirSync(dir, { recursive: true })
  const taken = new Set<string>()
  const saved: Attachment[] = []
  for (const file of files) {
    let name = sanitizeFilename(file.name)
    for (let n = 2; taken.has(name); n++) name = name.replace(/(\.[^.]*)?$/, `-${n}$1`)
    taken.add(name)
    await writeFile(join(dir, name), file.stream())
    saved.push({ name, size: file.size, type: file.type })
  }
  return saved
}

export function removeAttachments(followupIds: number[]): void {
  for (const id of followupIds) rmSync(followupAttachmentsDir(id), { recursive: true, force: true })
}
