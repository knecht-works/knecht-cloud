import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { AGENT_CONFIG_JSON, extractAgentCatalog, matchCommand, mergeAgentCatalogs, referencedSkills, skillHint, type AgentCatalog } from '#shared/utils/agent-config'
import { CHAT_COMMANDS } from '#shared/utils/followup'
import { listAgentConfigFiles } from '#server/stores/agent-config'
import { knechtAgentFiles } from '#server/utils/knechte'
import { sessionCheckoutDir } from '#server/utils/storage'

const MAX_FILE_BYTES = 64 * 1024
const MAX_PROJECT_FILES = 200
const RESERVED_COMMANDS = CHAT_COMMANDS.map(c => c.name.slice(1))

function insideRoot(target: string, root: string): boolean {
  const real = realpathSync(target)
  return real === root || real.startsWith(`${root}${sep}`)
}

function readSafeText(filePath: string, root: string): string | null {
  try {
    const stat = lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) return null
    if (!insideRoot(filePath, root)) return null
    return readFileSync(filePath, 'utf8')
  }
  catch {
    return null
  }
}

// Reads only regular files inside the checkout without following symlinks: the checkout is sandbox-writable.
export function readProjectOpencodeFiles(checkoutDir: string): [string, string][] {
  if (!existsSync(checkoutDir)) return []
  let root: string
  try {
    root = realpathSync(checkoutDir)
  }
  catch {
    return []
  }

  const out: [string, string][] = []
  const opencodeDir = join(root, '.opencode')

  const rootJson = readSafeText(join(root, AGENT_CONFIG_JSON), root)
  if (rootJson !== null) out.push([AGENT_CONFIG_JSON, rootJson])
  const dirJson = readSafeText(join(opencodeDir, AGENT_CONFIG_JSON), root)
  if (dirJson !== null) out.push([AGENT_CONFIG_JSON, dirJson])

  const walk = (dir: string, prefix: string) => {
    if (out.length >= MAX_PROJECT_FILES) return
    let stat
    try {
      stat = lstatSync(dir)
    }
    catch {
      return
    }
    if (!stat.isDirectory() || stat.isSymbolicLink() || !insideRoot(dir, root)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= MAX_PROJECT_FILES) return
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      const rel = `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        walk(full, rel)
      }
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        const text = readSafeText(full, root)
        if (text !== null) out.push([rel, text])
      }
    }
  }

  // opencode reads both singular and plural folder names; walk plural second so it wins on duplicate names.
  walk(join(opencodeDir, 'command'), 'commands')
  walk(join(opencodeDir, 'commands'), 'commands')
  walk(join(opencodeDir, 'agent'), 'agents')
  walk(join(opencodeDir, 'agents'), 'agents')
  // The Claude Code and agents.md folders too: opencode loads their skills as well.
  for (const dir of [join(root, '.claude/skills'), join(root, '.agents/skills'), join(opencodeDir, 'skill'), join(opencodeDir, 'skills')]) {
    walk(dir, 'skills')
  }
  return out
}

// Fingerprints root opencode.json(c) plus everything under .opencode/ (commands, agents, skills, plugins, tools)
// so a warm server reloads after any edit to project opencode files instead of running stale definitions.
export function hashProjectOpencodeFiles(checkoutDir: string): string {
  const hash = createHash('sha256')
  if (!existsSync(checkoutDir)) return hash.digest('hex')
  let root: string
  try {
    root = realpathSync(checkoutDir)
  }
  catch {
    return hash.digest('hex')
  }

  const entries: { key: string, value: string | Buffer }[] = []
  const addFile = (full: string, key: string) => {
    try {
      const stat = lstatSync(full)
      if (!stat.isFile() || stat.isSymbolicLink() || !insideRoot(full, root)) return
      const value = stat.size <= MAX_FILE_BYTES ? readFileSync(full) : `${stat.size}:${stat.mtimeMs}`
      entries.push({ key, value })
    }
    catch {
      // Unreadable or vanished mid-walk.
    }
  }

  for (const name of [AGENT_CONFIG_JSON, 'opencode.jsonc']) {
    addFile(join(root, name), name)
  }

  const walkAll = (dir: string, prefix: string) => {
    if (entries.length >= MAX_PROJECT_FILES) return
    let stat
    try {
      stat = lstatSync(dir)
    }
    catch {
      return
    }
    if (!stat.isDirectory() || stat.isSymbolicLink() || !insideRoot(dir, root)) return
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entries.length >= MAX_PROJECT_FILES) return
      if (entry.isSymbolicLink() || entry.name === 'node_modules' || entry.name === '.git') continue
      const full = join(dir, entry.name)
      const rel = `${prefix}/${entry.name}`
      if (entry.isDirectory()) walkAll(full, rel)
      else if (entry.isFile()) addFile(full, rel)
    }
  }

  walkAll(join(root, '.opencode'), '.opencode')
  entries.sort((a, b) => a.key.localeCompare(b.key))
  for (const entry of entries) {
    hash.update(entry.key).update('\0').update(entry.value).update('\0')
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

// What every project has, for prompts that are written without a session.
export function globalAgentCatalog(): AgentCatalog {
  const globalCatalog = extractAgentCatalog(readGlobalCatalogFiles(), 'global')
  const knechtCatalog = extractAgentCatalog(Object.entries(knechtAgentFiles()), 'knecht')
  return mergeAgentCatalogs(globalCatalog, knechtCatalog, RESERVED_COMMANDS)
}

export function sessionAgentCatalog(sessionId: number): AgentCatalog {
  const projectCatalog = extractAgentCatalog(readProjectOpencodeFiles(sessionCheckoutDir(sessionId)), 'project')
  return mergeAgentCatalogs(globalAgentCatalog(), projectCatalog, RESERVED_COMMANDS)
}

// What a prompt calls by name, read the same way for a follow-up and for a workflow step.
export function promptCalls(sessionId: number, prompt: string) {
  const catalog = sessionAgentCatalog(sessionId)
  return {
    command: matchCommand(catalog, prompt),
    hint: skillHint(referencedSkills(prompt, catalog.skills.map(s => s.name))),
  }
}
