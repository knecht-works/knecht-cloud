export const DUMP_TABLE_GROUPS = [
  { id: 'forms', label: 'Form submissions' },
  { id: 'customers', label: 'Customers and orders' },
  { id: 'logs', label: 'Logs and sessions' },
  { id: 'maybe', label: 'Might contain personal data' },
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
  /** Whether Knecht knows which tables this stack's own tools strip. */
  hasList: boolean
  groups: { id: DumpTableGroupId, tables: DumpTable[] }[]
  accounts: DumpTable[]
  other: DumpTable[]
}

export interface DumpUpload {
  name: string
  size: number
  reading: boolean
}

/** Only tables from a stack's list: a heuristic hit says nothing about whether the site runs without the table. */
export function preselectedTables(tables: DumpTables): string[] {
  return tables.groups.filter(g => g.id !== 'maybe').flatMap(g => g.tables.map(t => t.name))
}
