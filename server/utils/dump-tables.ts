import type { DumpTable, DumpTableGroupId, DumpTables } from '#shared/utils/dump-tables'
import { DUMP_TABLE_GROUPS } from '#shared/utils/dump-tables'

const snakeCase = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
const tableName = (name: string) => snakeCase(name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name)

const EPHEMERAL_TABLE = new RegExp(`(?:^|_)(?:${[
  'caches?',
  'cachetags',
  'templatecaches?',
  '(?:php_?)?sessions?',
  'semaphore',
  'locks?',
  'flood',
  'batch',
  'key_value_expire',
  'queues?',
  'enqueue',
  'jobs',
  'job_batches',
  'messenger_messages',
  'dead_message',
  'logs?',
  'logging',
  'accesslog',
  'watchdog',
  'visitors?',
  'password_resets?',
  'password_reset_tokens',
  'temp',
  'tmp',
  'idx',
  'transients?',
  'resourcepaths',
  'assetindexdata',
  '(?:asset|image)transformindex',
  'telescope',
  'pulse',
  'cron_schedule',
].join('|')})(?:$|_)`)

const PERSONAL_COLUMN = new RegExp(`(?:^|_)(?:${[
  '(?:pass|passwd|password|pwd)(?:_?(?:hash|digest))?',
  'e?mail(?:_?address)?',
  '(?:tele)?phone(?:_?(?:number|no|num))?',
  'mobile_?(?:phone|number)',
  'cell_?phone',
  'tel',
  'fax',
  'ip(?:_?address)?',
  'ipv[46]',
  'remote_?addr(?:ess)?',
  '(?:first|last|sur|full|given|family|middle|maiden|nick|user)_?name',
  '[fl]name',
  'gender',
  'nationality',
  'street',
  'address(?:_?(?:line)?_?[0-9])?',
  'po_?box',
  'zip(?:_?code)?',
  'post(?:al)?_?code',
  'birth_?(?:day|date)',
  'date_?of_?birth',
  'dob',
  'iban',
  'bic',
  'bank_?account(?:_?number)?',
  'cc_(?:number(?:_enc)?|num|last_?4|owner)',
  'credit_?card(?:_?number)?',
  'card_?number',
  'cvv',
  'cvc',
  'ssn',
  'social_?security(?:_?number)?',
  'passport(?:_?(?:no|number))?',
  'national_?id',
  'tax_?(?:id|number)',
  'vat_?(?:id|number)',
  'taxvat',
  'vor_?name',
  'nach_?name',
  'familien_?name',
  'stra(?:ss|ß)e',
  'haus_?(?:nummer|nr)',
  'plz',
  'postleitzahl',
  'adresse',
  'anschrift',
  'telefon(?:_?(?:nummer|nr))?',
  'handy(?:_?(?:nummer|nr))?',
  'mobil(?:_?(?:nummer|nr))?',
  'geburts_?(?:datum|tag)',
  'geschlecht',
  'steuer_?(?:id|nummer|nr)',
  'ust_?id',
  'sozialversicherungs_?(?:nummer|nr)',
].join('|')})$`)

interface ScannedDumpTable {
  name: string
  columns: string[]
  bytes: number
  emails?: boolean
}

type Group = DumpTableGroupId | 'other'

function classify(table: ScannedDumpTable): { group: Group, reason?: string } {
  if (EPHEMERAL_TABLE.test(tableName(table.name))) return { group: 'ephemeral' }
  const personal = table.columns.filter(c => PERSONAL_COLUMN.test(snakeCase(c)))
  if (personal.length) return { group: 'personal', reason: `${personal.length > 1 ? 'columns' : 'column'} ${personal.slice(0, 3).join(', ')}` }
  if (table.emails) return { group: 'personal', reason: 'rows look like email addresses' }
  return { group: 'other' }
}

export function classifyTables(scan: { tables: ScannedDumpTable[], complete: boolean }): DumpTables {
  const byGroup = new Map<Group, DumpTable[]>()
  for (const table of scan.tables) {
    const { group, reason } = classify(table)
    const list = byGroup.get(group) ?? []
    byGroup.set(group, list)
    list.push({ name: table.name, bytes: table.bytes, ...(reason && { reason }) })
  }
  const sorted = (group: Group) => (byGroup.get(group) ?? []).sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  return {
    complete: scan.complete,
    groups: DUMP_TABLE_GROUPS.flatMap(({ id }) => byGroup.has(id) ? [{ id, tables: sorted(id) }] : []),
    other: sorted('other'),
  }
}
