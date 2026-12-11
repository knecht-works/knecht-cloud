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
