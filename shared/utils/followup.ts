import { parseSlashCommand, referencedSkills } from './agent-config'
import { formatBytes } from './bytes'
import type { TurnStatus } from './status'

// What Knecht does with the preview between two turns of the agent. A later one covers those before it.
export const PREVIEW_ACTIONS = {
  restart: { verb: 'restart', past: 'restarted', running: 'Restarting the preview', done: 'Restarted the preview' },
  start: { verb: 'boot', past: 'booted', running: 'Booting the preview', done: 'Booted the preview' },
  rebuild: { verb: 'rebuild', past: 'rebuilt', running: 'Rebuilding the preview', done: 'Rebuilt the preview' },
  check: { verb: 'boot from a fresh checkout', past: 'booted from a fresh checkout', running: 'Booting from a fresh checkout', done: 'Booted from a fresh checkout' },
  save: { verb: 'save the database and boot from a fresh checkout', past: 'saved the database and booted from a fresh checkout', running: 'Saving the database and booting', done: 'Saved the database and booted' },
} as const

export type PreviewAction = keyof typeof PREVIEW_ACTIONS

export const MAX_ATTACHMENTS = 10
export const MAX_ATTACHMENTS_BYTES = 100 * 1024 * 1024

export interface AttachmentLimitError {
  statusCode: 400 | 413
  message: string
}

export function checkAttachments(files: readonly { size: number }[]): AttachmentLimitError | null {
  if (files.length > MAX_ATTACHMENTS) {
    return { statusCode: 400, message: `At most ${MAX_ATTACHMENTS} files per message (${files.length} attached).` }
  }
  const total = files.reduce((sum, f) => sum + f.size, 0)
  if (total > MAX_ATTACHMENTS_BYTES) {
    return { statusCode: 413, message: `At most ${MAX_ATTACHMENTS_BYTES / 1024 / 1024} MB in total per message (${formatBytes(total)} attached).` }
  }
  return null
}

export const PUBLISH_FOLLOWUP_PROMPT = [
  'Publish your work from this run:',
  '1. Review the uncommitted changes with `git status` and `git diff`.',
  '2. If the run is not on a work branch yet, create one with `git checkout -b <name>` (a short descriptive name).',
  '3. Commit the changes in logical chunks with proper commit messages.',
  '4. Open a pull request with `knecht-git open-pr`: the title and description must summarize what was changed and why, based on what you actually did.',
  'If there is nothing to publish, say so and stop.',
].join('\n')

export const CLEAR_COMMAND = '/clear'
export const COMPACT_COMMAND = '/compact'
export const PR_COMMAND = '/pr'

export const CHAT_COMMANDS = [
  { name: CLEAR_COMMAND, description: 'Start a fresh agent session and clear the window.' },
  { name: COMPACT_COMMAND, description: 'Summarize the conversation into a fresh session and clear the window.' },
  { name: PR_COMMAND, description: 'Commit the work and open a pull request.' },
] as const

const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])

// Uploaders pick the type: only raster images are ever rendered by the browser, anything else is a download.
export function inlineAttachmentType(type: string): string | null {
  const base = type.split(/[;,]/)[0]!.trim().toLowerCase()
  return INLINE_IMAGE_TYPES.has(base) ? base : null
}

export interface SteerPromptCheck {
  prompt: string
  hasAttachments?: boolean
  customCommandNames?: Iterable<string>
  skillNames?: Iterable<string>
  requestedModel?: string | null
  runningModel?: string | null
  defaultModel?: string | null
}

// Steering injects text into the active turn, so commands that need a fresh turn,
// custom /commands (executed via POST /command), named skills (they need the load hint),
// attachments, and model switches queue instead.
export function canSteerPrompt(opts: SteerPromptCheck): boolean {
  const value = opts.prompt.trim()
  if (!value || opts.hasAttachments) return false
  if (value === CLEAR_COMMAND || value === COMPACT_COMMAND) return false
  const command = parseSlashCommand(value)
  if (command && opts.customCommandNames) {
    for (const name of opts.customCommandNames) {
      if (name === command.name) return false
    }
  }
  if (opts.skillNames && referencedSkills(value, opts.skillNames).length) return false
  const effectiveRequested = opts.requestedModel ?? opts.defaultModel ?? null
  const effectiveRunning = opts.runningModel ?? opts.defaultModel ?? null
  if (effectiveRequested && effectiveRunning && effectiveRequested !== effectiveRunning) return false
  return true
}

// Null when the turn itself can start over.
export function turnRetryRefusal(turn: { status: TurnStatus, origin: string }): string | null {
  if (turn.status !== 'failed') return 'Only a failed turn can be retried.'
  return turn.origin === 'workflow' ? 'A workflow step is retried with its run.' : null
}
