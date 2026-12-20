import { formatBytes } from '#shared/utils/bytes'

export const DUMP_TABLE_GROUPS = [
  { id: 'personal', label: 'Might contain personal data' },
  { id: 'ephemeral', label: 'Caches, queues and sessions' },
] as const

export type DumpTableGroupId = typeof DUMP_TABLE_GROUPS[number]['id']

export interface DumpTable {
  name: string
  bytes: number
  reason?: string
}

export interface DumpTables {
  /** False when the dump could not be read to its end, so tables may be missing. */
  complete: boolean
  groups: { id: DumpTableGroupId, tables: DumpTable[] }[]
  other: DumpTable[]
}

// A dump build copies a ready base only to empty tables in it, and exports the emptied database after.
const EMPTYING_STEPS = new Set(['copying', 'emptying', 'exporting'])

export function emptyingFailed(build: { from: string, state: string, step?: string } | null | undefined): boolean {
  return build?.from === 'dump' && build.state === 'failed' && !!build.step && EMPTYING_STEPS.has(build.step)
}

/** The size of a table's rows: a table with a few rows must not read like an empty one. */
export function formatRowBytes(bytes: number): string {
  if (!bytes) return '0 KB'
  return bytes < 1024 ? '< 1 KB' : formatBytes(bytes)
}
