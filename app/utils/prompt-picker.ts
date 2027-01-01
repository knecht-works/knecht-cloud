import type { AgentCatalogEntry } from '#shared/utils/agent-config'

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

const nameOf = (item: PickerItem) => item.label.replace(/^[/@]/, '').toLowerCase()

export function rankItems(items: PickerItem[], query: string): PickerItem[] {
  const q = query.toLowerCase()
  return items
    .filter(i => nameOf(i).includes(q))
    .sort((a, b) => Number(nameOf(b).startsWith(q)) - Number(nameOf(a).startsWith(q)))
}

export function agentItemsAt(text: string, caret: number, agents: AgentCatalogEntry[]): PickerItem[] {
  const query = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[1]
  if (query === undefined) return []
  return rankItems(agents.map(a => ({
    label: `@${a.name}`,
    description: a.description,
    insert: `@${a.name} `,
    start: caret - query.length - 1,
    end: caret,
    agent: a.name,
    badge: a.source === 'global' ? undefined : a.source,
  })), query)
}

// The space after a name is not doubled when the text already goes on with one.
export function insertText(text: string, item: PickerItem): string {
  return item.insert.endsWith(' ') && text[item.end] === ' ' ? item.insert.slice(0, -1) : item.insert
}
