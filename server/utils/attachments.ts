import { renameSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Attachment, Followup } from '#server/db/schema'
import { dataDir, sanitizeFilename } from '#server/utils/storage'

export const SANDBOX_ATTACHMENTS_DIR = '/tmp/knecht-attachments'

export function followupAttachmentsDir(followupId: number): string {
  return join(dataDir(), 'attachments', String(followupId))
}

export function sandboxAttachmentPath(followupId: number, name: string): string {
  return `${SANDBOX_ATTACHMENTS_DIR}/${followupId}/${name}`
}

// A queued follow-up can start at any moment, so its row is only created, by `create`, once the files are on disk.
export async function createWithAttachments(files: File[], create: (attachments: Attachment[]) => Followup): Promise<Followup> {
  if (!files.length) return create([])
  const root = join(dataDir(), 'attachments')
  await mkdir(root, { recursive: true })
  const staging = await mkdtemp(join(root, 'upload-'))
  try {
    const followup = create(await writeAttachments(staging, files))
    renameSync(staging, followupAttachmentsDir(followup.id))
    return followup
  }
  finally {
    await rm(staging, { recursive: true, force: true })
  }
}

// Names are sanitized and made unique so two "screenshot.png" never overwrite each other.
async function writeAttachments(dir: string, files: File[]): Promise<Attachment[]> {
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
