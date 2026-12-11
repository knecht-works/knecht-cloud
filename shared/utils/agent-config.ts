import { parseDocument } from 'yaml'

export const AGENT_CONFIG_SOURCES = ['knecht', 'github'] as const
export type AgentConfigSource = typeof AGENT_CONFIG_SOURCES[number]

export const AGENT_CONFIG_LIMITS = {
  // AGENTS.md is part of every prompt; skills only cost their description until loaded.
  rulesBytes: 32 * 1024,
  totalBytes: 5 * 1024 * 1024,
  files: 500,
} as const

export const AGENT_CONFIG_RULES = 'AGENTS.md'
export const AGENT_CONFIG_JSON = 'opencode.json'
export const AGENT_CONFIG_FOLDERS = ['skills', 'commands', 'agents']

// Everything else in opencode.json (mcp, plugin, provider, model, ...) is Knecht's to decide.
// Not "tools": opencode reads it before Knecht's allow-all in "permission", so it would never apply.
export const KEPT_OPENCODE_JSON_KEYS = ['agent', 'agents', 'command', 'commands', 'permission', 'permissions'] as const

const SEGMENT_RE = /^[\w@+-][\w.@+-]*$/

// The parts of opencode's global config dir that work the same locally and in Knecht.
export function isAgentConfigPath(path: string): boolean {
  const parts = path.split('/')
  if (parts.some(p => !SEGMENT_RE.test(p))) return false
  if (parts.length === 1) return path === AGENT_CONFIG_RULES || path === AGENT_CONFIG_JSON
  const [top] = parts
  if (top === 'skills') return parts.length >= 3
  if (top === 'commands' || top === 'agents') return path.endsWith('.md')
  return false
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export interface AgentConfigIssue {
  // An error is something Knecht refuses to save; opencode works around a warning.
  level: 'error' | 'warning'
  message: string
}

const ASK_WARNING: AgentConfigIssue = { level: 'warning', message: 'Knecht answers every "ask" with allow: nobody is there to confirm during a run. Use "deny" to forbid something.' }

// What opencode would trip over in a file, checked live while typing and on every synced file.
export function agentConfigIssues(path: string, content: string, paths: string[]): AgentConfigIssue[] {
  if (path === AGENT_CONFIG_JSON) return jsonIssues(content)
  if (path.startsWith('skills/') && !path.endsWith('/SKILL.md')) {
    const reached = paths.some(p => p.endsWith('/SKILL.md') && path.startsWith(p.slice(0, -'SKILL.md'.length)))
    return reached ? [] : [{ level: 'warning', message: 'opencode only reads files in a skill folder, next to or below its SKILL.md.' }]
  }
  if (!path.endsWith('.md') || path === AGENT_CONFIG_RULES) return []
  const match = FRONTMATTER_RE.exec(content)
  const doc = match ? parseDocument(match[1] ?? '') : null
  if (doc?.errors.length) return [{ level: 'warning', message: `The frontmatter is not valid YAML: ${doc.errors[0]!.message.split('\n')[0]!.replace(/:$/, '')}` }]
  const data: unknown = doc?.toJSON()
  const fields = isRecord(data) ? data : {}
  const described = typeof fields.description === 'string' && fields.description.trim() !== ''
  const issues: AgentConfigIssue[] = []
  if (path.endsWith('/SKILL.md') && !described) {
    issues.push({ level: 'warning', message: 'Add a description to the frontmatter: the agent picks a skill only by its description.' })
  }
  if (path.startsWith('agents/') && fields.mode !== 'primary' && !described) {
    issues.push({ level: 'warning', message: 'Add a description to the frontmatter: the agent hands work to a subagent only by its description.' })
  }
  if (path.startsWith('agents/') && asks(fields)) issues.push(ASK_WARNING)
  return issues
}

function jsonIssues(content: string): AgentConfigIssue[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  }
  catch (e) {
    return [{ level: 'error', message: `Not valid JSON: ${(e as Error).message}` }]
  }
  if (!isRecord(parsed)) return [{ level: 'error', message: 'opencode.json must contain a JSON object.' }]
  const issues: AgentConfigIssue[] = []
  const kept = new Set<string>(KEPT_OPENCODE_JSON_KEYS)
  const ignored = Object.keys(parsed).filter(k => !kept.has(k) && k !== '$schema')
  if (ignored.length) {
    issues.push({ level: 'warning', message: `Knecht ignores ${ignored.join(', ')} in opencode.json: set those in Knecht instead.` })
  }
  const agents = [parsed.agent, parsed.agents].flatMap(a => isRecord(a) ? Object.values(a) : [])
  if ([parsed, ...agents].some(asks)) issues.push(ASK_WARNING)
  return issues
}

// opencode reads rules from "permission" (a map) and "permissions" (a list of { action, resource, effect }).
function asks(config: unknown): boolean {
  if (!isRecord(config)) return false
  const effects = (value: unknown): unknown[] => Array.isArray(value) ? value.flatMap(effects) : isRecord(value) ? Object.values(value).flatMap(effects) : [value]
  return effects([config.permission, config.permissions]).includes('ask')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export interface AgentConfigFileView {
  path: string
  size: number
  // Null for a binary file.
  content: string | null
}

export interface AgentConfigView {
  source: AgentConfigSource
  repo: string | null
  branch: string | null
  dir: string
  revision: string | null
  error: string | null
  files: AgentConfigFileView[]
}

export interface AgentCatalogEntry {
  name: string
  description: string
  source: 'global' | 'project'
}

export interface AgentCatalog {
  commands: AgentCatalogEntry[]
  agents: AgentCatalogEntry[]
}

function parseFrontmatter(content: string): Record<string, unknown> {
  const match = FRONTMATTER_RE.exec(content)
  if (!match) return {}
  const doc = parseDocument(match[1] ?? '')
  if (doc.errors.length) return {}
  const data: unknown = doc.toJSON()
  return isRecord(data) ? data : {}
}

function isHiddenAgent(fields: Record<string, unknown>): boolean {
  return fields.mode === 'primary' || fields.disable === true || fields.hidden === true
}

export function extractAgentCatalog(files: Iterable<[string, string]>, source: 'global' | 'project'): AgentCatalog {
  const commands = new Map<string, AgentCatalogEntry>()
  const agents = new Map<string, AgentCatalogEntry>()
  const list = [...files]

  // Parse opencode.json first so markdown files take precedence on the same name.
  for (const [path, content] of list) {
    if (path !== AGENT_CONFIG_JSON) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    }
    catch {
      continue
    }
    if (!isRecord(parsed)) continue
    for (const bucket of [parsed.command, parsed.commands]) {
      if (!isRecord(bucket)) continue
      for (const [rawName, def] of Object.entries(bucket)) {
        const name = rawName.trim()
        if (!name) continue
        const description = isRecord(def) && typeof def.description === 'string' ? def.description.trim() : ''
        commands.set(name, { name, description, source })
      }
    }
    for (const bucket of [parsed.agent, parsed.agents]) {
      if (!isRecord(bucket)) continue
      for (const [rawName, def] of Object.entries(bucket)) {
        const name = rawName.trim()
        if (!name || (isRecord(def) && isHiddenAgent(def))) continue
        const description = isRecord(def) && typeof def.description === 'string' ? def.description.trim() : ''
        agents.set(name, { name, description, source })
      }
    }
  }

  for (const [path, content] of list) {
    if (path.startsWith('commands/') && path.endsWith('.md')) {
      const name = path.slice('commands/'.length, -'.md'.length)
      if (!name) continue
      const fields = parseFrontmatter(content)
      const description = typeof fields.description === 'string' ? fields.description.trim() : ''
      commands.set(name, { name, description, source })
    }
    else if (path.startsWith('agents/') && path.endsWith('.md')) {
      const name = path.slice('agents/'.length, -'.md'.length)
      if (!name) continue
      const fields = parseFrontmatter(content)
      if (isHiddenAgent(fields)) continue
      const description = typeof fields.description === 'string' ? fields.description.trim() : ''
      agents.set(name, { name, description, source })
    }
  }

  const byName = (a: AgentCatalogEntry, b: AgentCatalogEntry) => a.name.localeCompare(b.name)
  return {
    commands: [...commands.values()].sort(byName),
    agents: [...agents.values()].sort(byName),
  }
}

export function mergeAgentCatalogs(global: AgentCatalog, project: AgentCatalog, reservedCommands: string[] = []): AgentCatalog {
  const reserved = new Set(reservedCommands)
  const merge = (a: AgentCatalogEntry[], b: AgentCatalogEntry[], skip?: Set<string>) => {
    const map = new Map<string, AgentCatalogEntry>()
    for (const item of [...a, ...b]) {
      if (skip?.has(item.name)) continue
      map.set(item.name, item)
    }
    return [...map.values()].sort((x, y) => x.name.localeCompare(y.name))
  }
  return {
    commands: merge(global.commands, project.commands, reserved),
    agents: merge(global.agents, project.agents),
  }
}

const SLASH_INPUT_RE = /^\/([\w@+-][\w.@+/:-]*)(?:\s+([\s\S]*))?$/
const PLACEHOLDER_RE = /\$(?:ARGUMENTS|[1-9]\d*)\b/

function parseCommandArgs(raw: string): string[] {
  const args: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    args.push(m[1] ?? m[2] ?? m[3] ?? '')
  }
  return args
}

// Expands a custom /command template with opencode's $ARGUMENTS and $1..$N placeholders.
// Later scopes win (pass global before project); within a scope, markdown beats opencode.json.
export function expandAgentCommand(input: string, ...scopes: Iterable<[string, string]>[]): string | null {
  const match = SLASH_INPUT_RE.exec(input.trim())
  if (!match) return null
  const name = match[1]!
  const rawArgs = (match[2] ?? '').trim()

  let template: string | null = null
  let agent: string | undefined

  const readJson = (content: string) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    }
    catch {
      return
    }
    if (!isRecord(parsed)) return
    for (const bucket of [parsed.command, parsed.commands]) {
      if (!isRecord(bucket)) continue
      const def = bucket[name]
      if (isRecord(def) && typeof def.template === 'string') {
        template = def.template
        agent = typeof def.agent === 'string' && def.agent.trim() ? def.agent.trim() : undefined
      }
    }
  }

  const targetMd = `commands/${name}.md`
  for (const scope of scopes) {
    const list = [...scope]
    for (const [path, content] of list) {
      if (path === AGENT_CONFIG_JSON) readJson(content)
    }
    for (const [path, content] of list) {
      if (path !== targetMd) continue
      const fm = FRONTMATTER_RE.exec(content)
      const fields = fm ? parseFrontmatter(content) : {}
      template = fm ? content.slice(fm[0].length) : content
      agent = typeof fields.agent === 'string' && fields.agent.trim() ? fields.agent.trim() : undefined
    }
  }

  if (template === null) return null
  const positional = parseCommandArgs(rawArgs)
  const hasPlaceholder = PLACEHOLDER_RE.test(template)
  let expanded = template
    .replace(/\$ARGUMENTS\b/g, () => rawArgs)
    .replace(/\$([1-9]\d*)\b/g, (_, idx: string) => positional[Number(idx) - 1] ?? '')
    .trim()
  if (!hasPlaceholder && rawArgs) {
    expanded = expanded ? `${expanded}\n\n${rawArgs}` : rawArgs
  }
  if (agent && !new RegExp(`@${agent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(expanded)) {
    expanded = `Use @${agent} for this task.\n\n${expanded}`
  }
  return expanded || null
}
