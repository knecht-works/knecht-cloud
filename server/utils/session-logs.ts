import { z } from 'zod'
import { stripAnsi } from '#shared/utils/ansi'
import { listRunServices, serviceLogs } from '#server/daemon/sandbox'
import { latestSessionStep, readStepLog } from '#server/stores/run-steps'

export const BOOT_LOG = 'boot'
export const DEFAULT_LOG_LINES = 200

export const logLinesSchema = z.union([z.number().int().min(1), z.literal('all')]).default(DEFAULT_LOG_LINES)
export type LogLines = z.output<typeof logLinesSchema>

export interface SessionLogs {
  // Null when the session has no such source.
  text: string | null
  sources: string[]
}

export async function readSessionLogs(sessionId: number, source: string, lines: LogLines): Promise<SessionLogs> {
  const boot = latestSessionStep(sessionId, 'ddev-start')
  // Stopped ones too: a crashed service is the one worth reading.
  const sources = [...await listRunServices(sessionId, { stopped: true }), ...(boot ? [BOOT_LOG] : [])]
  if (!sources.includes(source)) return { text: null, sources }
  const text = boot && source === BOOT_LOG
    ? lastLines(readStepLog(boot.runId, boot.id) ?? '', lines)
    : await serviceLogs(sessionId, source, lines)
  return { text: stripAnsi(text), sources }
}

function lastLines(text: string, lines: LogLines): string {
  if (lines === 'all') return text
  const all = text.trimEnd().split('\n')
  return all.length > lines ? `${all.slice(-lines).join('\n')}\n` : text
}
