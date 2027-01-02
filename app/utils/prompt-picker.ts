import type { AgentCatalog, AgentCatalogEntry } from '#shared/utils/agent-config'
import type { PromptTokenNames } from '#shared/utils/prompt-tokens'
import type { StepVar } from '~/utils/steps/define'

// One row of the list that opens while typing. Picking it replaces start to end with insert.
export interface PickerItem {
  label: string
  description?: string
  insert: string
  start: number
  end: number
  agent?: string
  badge?: string
}

// Everything a prompt can name where it is written. The chips and the list that opens while typing both read it.
export interface PromptCatalog extends AgentCatalog {
  variables?: StepVar[]
}

export function promptNames(catalog: PromptCatalog): PromptTokenNames {
  const names = (entries: AgentCatalogEntry[]) => entries.map(e => e.name)
  return {
    commands: names(catalog.commands),
    skills: names(catalog.skills),
    agents: names(catalog.agents),
    variables: catalog.variables?.map(v => v.path),
  }
}

const nameOf = (item: PickerItem) => item.label.replace(/^[/@]/, '').toLowerCase()

function rankItems(items: PickerItem[], query: string): PickerItem[] {
  const q = query.toLowerCase()
  return items
    .filter(i => nameOf(i).includes(q))
    .sort((a, b) => Number(nameOf(b).startsWith(q)) - Number(nameOf(a).startsWith(q)))
}

export function variableItemsAt(text: string, caret: number, variables: StepVar[]): PickerItem[] {
  const open = /\{\{\s*([\w.]*)$/.exec(text.slice(0, caret))
  if (!open) return []
  const closing = /^\s*\}\}/.exec(text.slice(caret))?.[0].length ?? 0
  return rankItems(variables.map(v => ({
    label: v.path,
    description: v.hint,
    insert: `{{ ${v.path} }}`,
    start: open.index,
    end: caret + closing,
  })), open[1]!)
}

export function promptItemsAt(text: string, caret: number, catalog: PromptCatalog): PickerItem[] {
  const [, sign, query] = /(?:^|\s)([/@])(\S*)$/.exec(text.slice(0, caret)) ?? []
  if (!sign || query === undefined) return variableItemsAt(text, caret, catalog.variables ?? [])

  const start = caret - query.length - 1
  const item = (entry: AgentCatalogEntry, badge?: string): PickerItem => ({
    label: `${sign}${entry.name}`,
    description: entry.description,
    insert: `${sign}${entry.name} `,
    start,
    end: caret,
    badge,
  })
  if (sign === '@') {
    return rankItems(catalog.agents.map(a => ({ ...item(a, a.source === 'global' ? undefined : a.source), agent: a.name })), query)
  }
  const commands = start === 0 ? catalog.commands : []
  const skills = catalog.skills.filter(s => !commands.some(c => c.name === s.name))
  return rankItems([
    ...commands.map(c => item(c, c.source === 'project' ? 'project' : undefined)),
    ...skills.map(s => item(s, s.source === 'project' ? 'project skill' : 'skill')),
  ], query)
}

// The space after a name is not doubled when the text already goes on with one.
export function insertText(text: string, item: PickerItem): string {
  return item.insert.endsWith(' ') && text[item.end] === ' ' ? item.insert.slice(0, -1) : item.insert
}
