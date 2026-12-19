export const DUMP_TABLE_GROUPS = [
  { id: 'ephemeral', label: 'Caches, queues and sessions' },
  { id: 'personal', label: 'Might contain personal data' },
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

export interface DumpUpload {
  name: string
  size: number
  reading: boolean
}
