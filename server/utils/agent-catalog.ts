import { createHash } from 'node:crypto'
import { AGENT_CONFIG_JSON, extractAgentCatalog, mergeAgentCatalogs, type AgentCatalog } from '#shared/utils/agent-config'
import { CHAT_COMMANDS } from '#shared/utils/followup'
import { listAgentConfigFiles } from '#server/stores/agent-config'
import { listConfined, readConfined } from '#server/utils/confined-fs'
import { sessionCheckoutDir } from '#server/utils/storage'

const MAX_FILE_BYTES = 64 * 1024
const MAX_PROJECT_FILES = 200
const MAX_HASHED_BYTES = 16 * 1024 * 1024
const RESERVED_COMMANDS = CHAT_COMMANDS.map(c => c.name.slice(1))

// Not everything a session puts there has to be readable.
function readOrNull(checkoutDir: string, path: string, maxBytes: number): Buffer | null {
  try {
    return readConfined(checkoutDir, path, maxBytes)
  }
  catch {
    return null
  }
}

function* filesUnder(checkoutDir: string, dir: string): Generator<string> {
  for (const { name, isFile, isDirectory } of listConfined(checkoutDir, dir)) {
    if (isFile) yield `${dir}/${name}`
    else if (isDirectory && name !== 'node_modules' && name !== '.git') yield* filesUnder(checkoutDir, `${dir}/${name}`)
  }
}

// opencode reads both singular and plural folder names; the plural comes second so it wins on duplicate names.
// The Claude Code and agents.md folders too: opencode loads their skills as well.
const OPENCODE_DIRS = [
  ['.opencode/command', 'commands'],
  ['.opencode/commands', 'commands'],
  ['.opencode/agent', 'agents'],
  ['.opencode/agents', 'agents'],
  ['.claude/skills', 'skills'],
  ['.agents/skills', 'skills'],
  ['.opencode/skill', 'skills'],
  ['.opencode/skills', 'skills'],
] as const

export function readProjectOpencodeFiles(checkoutDir: string): [string, string][] {
  const inDirs = OPENCODE_DIRS.values().flatMap(([dir, as]) => filesUnder(checkoutDir, dir)
    .filter(path => path.endsWith('.md'))
    .map(path => [as + path.slice(dir.length), path] as const))
  return [
    ...[AGENT_CONFIG_JSON, `.opencode/${AGENT_CONFIG_JSON}`].map(path => [AGENT_CONFIG_JSON, path] as const),
    ...inDirs.take(MAX_PROJECT_FILES),
  ].flatMap(([name, path]): [string, string][] => {
    const content = readOrNull(checkoutDir, path, MAX_FILE_BYTES)
    return content ? [[name, content.toString('utf8')]] : []
  })
}

// Fingerprints root opencode.json(c) plus everything under .opencode/ (commands, agents, skills, plugins, tools)
// so a warm server reloads after any edit to project opencode files instead of running stale definitions.
export function hashProjectOpencodeFiles(checkoutDir: string): string {
  const hash = createHash('sha256')
  let budget = MAX_HASHED_BYTES
  for (const path of [AGENT_CONFIG_JSON, 'opencode.jsonc', ...filesUnder(checkoutDir, '.opencode').take(MAX_PROJECT_FILES)]) {
    const content = readOrNull(checkoutDir, path, budget)
    if (!content) continue
    budget -= content.length
    hash.update(path).update('\0').update(content).update('\0')
  }
  return hash.digest('hex')
}

function readGlobalCatalogFiles(): [string, string][] {
  const files: [string, string][] = []
  for (const [path, content] of listAgentConfigFiles()) {
    if (path === AGENT_CONFIG_JSON || path.startsWith('commands/') || path.startsWith('agents/') || /^skills\/[^/]+\/SKILL\.md$/.test(path)) {
      files.push([path, content.toString('utf8')])
    }
  }
  return files
}

export function sessionAgentCatalog(sessionId: number): AgentCatalog {
  const globalCatalog = extractAgentCatalog(readGlobalCatalogFiles(), 'global')
  const projectCatalog = extractAgentCatalog(readProjectOpencodeFiles(sessionCheckoutDir(sessionId)), 'project')
  return mergeAgentCatalogs(globalCatalog, projectCatalog, RESERVED_COMMANDS)
}
