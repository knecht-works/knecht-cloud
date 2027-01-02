import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { AGENT_CONFIG_JSON, AGENT_CONFIG_LIMITS, AGENT_CONFIG_RULES, KEPT_OPENCODE_JSON_KEYS, isAgentConfigPath, type AgentConfigView } from '#shared/utils/agent-config'
import { getAgentConfigRow, listAgentConfigFiles, mutateAgentConfigFiles, readAgentConfigFile, replaceAgentConfigSnapshot, updateAgentConfigRow } from '#server/stores/agent-config'
import { readRepoBlob, readRepoTree } from '#server/utils/github-app'
import { tryParseJson } from '#server/utils/json'

export { getAgentConfigRow }

export class AgentConfigError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
  }
}

// A GitHub failure is the remote's, not the request's: 502 with its message.
export async function httpAgentConfig<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn()
  }
  catch (e) {
    if (isError(e)) throw e
    const statusCode = e instanceof AgentConfigError ? e.statusCode : 502
    throw createError({ statusCode, statusMessage: (e as Error).message })
  }
}

type Files = Map<string, Buffer>

const BLOB_CONCURRENCY = 8

export function readAgentConfigFiles(): Files {
  return listAgentConfigFiles()
}

export function prepareAgentConfig(input: Iterable<[string, Buffer]>): Files {
  const files: Files = new Map()
  for (const [path, content] of input) {
    if (!isAgentConfigPath(path)) continue
    files.set(path, path === AGENT_CONFIG_JSON ? keptOpencodeJson(content) : content)
  }
  assertNoPathConflicts(files.keys())
  assertLimits(files)
  return files
}

function assertNoPathConflicts(paths: Iterable<string>): void {
  const all = new Set(paths)
  for (const path of all) {
    for (let cut = path.indexOf('/'); cut !== -1; cut = path.indexOf('/', cut + 1)) {
      const prefix = path.slice(0, cut)
      if (all.has(prefix)) {
        throw new AgentConfigError(`${prefix} cannot be both a file and a folder`)
      }
    }
  }
}

// An imported or synced opencode.json often holds provider keys and MCP tokens; Knecht ignores those keys, so they are not stored.
function keptOpencodeJson(content: Buffer): Buffer {
  const parsed = assertValidOpencodeJson(content)
  const kept = Object.fromEntries(Object.entries(parsed).filter(([key]) => key === '$schema' || (KEPT_OPENCODE_JSON_KEYS as readonly string[]).includes(key)))
  return Buffer.from(`${JSON.stringify(kept, null, 2)}\n`)
}

function assertValidOpencodeJson(content: Buffer): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(content.toString('utf8'))
  }
  catch {
    throw new AgentConfigError(`${AGENT_CONFIG_JSON} is not valid JSON`)
  }
  if (!isRecord(parsed)) throw new AgentConfigError(`${AGENT_CONFIG_JSON} must contain a JSON object`)
  return parsed
}

function assertLimits(files: Files): void {
  if (files.size > AGENT_CONFIG_LIMITS.files) {
    throw new AgentConfigError(`The config has ${files.size} files, at most ${AGENT_CONFIG_LIMITS.files} are allowed`)
  }
  const total = [...files.values()].reduce((sum, b) => sum + b.length, 0)
  if (total > AGENT_CONFIG_LIMITS.totalBytes) {
    throw new AgentConfigError(`The config has ${formatKb(total)}, at most ${formatKb(AGENT_CONFIG_LIMITS.totalBytes)} are allowed`)
  }
  const rules = files.get(AGENT_CONFIG_RULES)?.length ?? 0
  if (rules > AGENT_CONFIG_LIMITS.rulesBytes) {
    throw new AgentConfigError(`${AGENT_CONFIG_RULES} has ${formatKb(rules)}, at most ${formatKb(AGENT_CONFIG_LIMITS.rulesBytes)} are allowed: it is part of every prompt`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatKb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`
}

export function contentRevision(files: Files): string {
  const hash = createHash('sha256')
  for (const path of [...files.keys()].sort()) {
    hash.update(path).update('\0').update(files.get(path)!).update('\0')
  }
  return hash.digest('hex').slice(0, 12)
}

function assertKnechtSource(): void {
  if (getAgentConfigRow().source !== 'knecht') {
    throw new AgentConfigError('The config comes from GitHub: change it in the repository')
  }
}

export function replaceAgentConfig(input: [string, Buffer][]): void {
  assertKnechtSource()
  const files = prepareAgentConfig(input)
  replaceAgentConfigSnapshot(files, { revision: contentRevision(files), error: null })
}

export function putAgentConfigFile(path: string, content: string): void {
  assertKnechtSource()
  if (!isAgentConfigPath(path)) throw new AgentConfigError(`${path} is not part of an opencode config`)
  const buf = Buffer.from(content)
  if (path === AGENT_CONFIG_JSON) assertValidOpencodeJson(buf)
  mutateAgentConfigFiles((files) => {
    files.set(path, buf)
    assertNoPathConflicts(files.keys())
    assertLimits(files)
    return { upsert: [path, buf], patch: { revision: contentRevision(files), error: null } }
  })
}

// A folder path deletes everything in it.
export function deleteAgentConfigFile(path: string): void {
  assertKnechtSource()
  mutateAgentConfigFiles((files) => {
    const doomed = [...files.keys()].filter(p => p === path || p.startsWith(`${path}/`))
    if (!doomed.length) throw new AgentConfigError(`${path} does not exist`, 404)
    for (const p of doomed) files.delete(p)
    return { remove: doomed, patch: { revision: contentRevision(files), error: null } }
  })
}

export interface GithubConfigSource {
  repo: string
  branch: string
  dir: string
}

async function fetchGithubConfig(
  source: GithubConfigSource,
  skipSha?: string,
): Promise<{ status: 'unchanged' } | { status: 'ok', sha: string, files: Files }> {
  const [owner = '', name = ''] = source.repo.split('/')
  const tree = await readRepoTree(owner, name, source.branch, source.dir, skipSha)
  if (tree.status === 'unchanged') return { status: 'unchanged' }
  if (tree.status === 'missing-dir') {
    throw new AgentConfigError(`${source.repo} has no folder ${source.dir} on ${source.branch}`)
  }
  // Only regular files: 120000 is a symlink, 160000 a submodule.
  const wanted = tree.entries.filter(e => isAgentConfigPath(e.path) && (e.mode === '100644' || e.mode === '100755'))
  if (wanted.length > AGENT_CONFIG_LIMITS.files) {
    throw new AgentConfigError(`The config has ${wanted.length} files, at most ${AGENT_CONFIG_LIMITS.files} are allowed`)
  }
  const total = wanted.reduce((sum, e) => sum + e.size, 0)
  if (total > AGENT_CONFIG_LIMITS.totalBytes) {
    throw new AgentConfigError(`The config has ${formatKb(total)}, at most ${formatKb(AGENT_CONFIG_LIMITS.totalBytes)} are allowed`)
  }
  const blobs: [string, Buffer][] = []
  for (let i = 0; i < wanted.length; i += BLOB_CONCURRENCY) {
    const batch = wanted.slice(i, i + BLOB_CONCURRENCY)
    blobs.push(...await Promise.all(batch.map(async e => [e.path, await readRepoBlob(owner, name, e.sha)] as [string, Buffer])))
  }
  return { status: 'ok', sha: tree.sha, files: prepareAgentConfig(blobs) }
}

// Guards async GitHub syncs so an older fetch can never overwrite a newer source switch.
let sourceGeneration = 0
let syncQueue: Promise<unknown> = Promise.resolve()
function serializeSync<T>(fn: () => Promise<T>): Promise<T> {
  const run = syncQueue.then(fn, fn)
  syncQueue = run.catch(() => {})
  return run
}

export function switchToGithubConfig(source: GithubConfigSource): Promise<void> {
  return serializeSync(async () => {
    const generation = sourceGeneration
    const fetched = await fetchGithubConfig(source)
    if (fetched.status !== 'ok' || sourceGeneration !== generation) return
    sourceGeneration++
    replaceAgentConfigSnapshot(fetched.files, {
      source: 'github',
      repo: source.repo,
      branch: source.branch,
      dir: source.dir,
      revision: fetched.sha,
      error: null,
    })
  })
}

export function switchToKnechtConfig(): void {
  sourceGeneration++
  mutateAgentConfigFiles(files => ({
    patch: { source: 'knecht', revision: contentRevision(files), error: null },
  }))
}

// A failed sync keeps the last good snapshot active and reports why.
export function syncAgentConfig(): Promise<void> {
  return serializeSync(async () => {
    const row = getAgentConfigRow()
    if (row.source !== 'github' || !row.repo || !row.branch) {
      throw new AgentConfigError('The config does not come from GitHub')
    }
    const generation = sourceGeneration
    try {
      const skipSha = row.error ? undefined : row.revision ?? undefined
      const fetched = await fetchGithubConfig({ repo: row.repo, branch: row.branch, dir: row.dir }, skipSha)
      if (sourceGeneration !== generation) return
      if (fetched.status === 'unchanged') return
      replaceAgentConfigSnapshot(fetched.files, { revision: fetched.sha, error: null })
    }
    catch (e) {
      if (sourceGeneration === generation) updateAgentConfigRow({ error: (e as Error).message })
      throw e
    }
  })
}

export function onAgentConfigRepoPush(fullName: string | undefined, branch: string): void {
  const row = getAgentConfigRow()
  if (row.source !== 'github' || row.branch !== branch) return
  if (!fullName || fullName.toLowerCase() !== row.repo?.toLowerCase()) return
  syncAgentConfig().catch(e => console.error('agent config sync after push failed:', (e as Error).message))
}

export function agentConfigView(): AgentConfigView {
  const row = getAgentConfigRow()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const files = [...listAgentConfigFiles()].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => {
    let text: string | null
    try {
      text = content.includes(0) ? null : decoder.decode(content)
    }
    catch {
      text = null
    }
    return { path, size: content.length, content: text }
  })
  return {
    source: row.source,
    repo: row.repo,
    branch: row.branch,
    dir: row.dir,
    revision: row.revision,
    error: row.error,
    files,
  }
}

export function agentConfigRules(): string {
  return readAgentConfigFile(AGENT_CONFIG_RULES)?.toString('utf8') ?? ''
}

// Synchronous for the data migration, which runs before the server takes requests.
export function prependAgentConfigRules(text: string): void {
  mutateAgentConfigFiles((files) => {
    const existing = files.get(AGENT_CONFIG_RULES)?.toString('utf8').trim()
    const buf = Buffer.from(`${[text.trim(), existing].filter(Boolean).join('\n\n')}\n`)
    files.set(AGENT_CONFIG_RULES, buf)
    return { upsert: [AGENT_CONFIG_RULES, buf], patch: { revision: contentRevision(files) } }
  })
}

export interface SandboxAgentConfig {
  // skills/, commands/ and agents/, by their path in opencode's config dir.
  files: Record<string, Buffer>
  rules: string
  config: Record<string, unknown>
}

export function sandboxAgentConfig(): SandboxAgentConfig {
  const result: SandboxAgentConfig = { files: {}, rules: '', config: {} }
  for (const [path, content] of listAgentConfigFiles()) {
    if (path === AGENT_CONFIG_RULES) {
      result.rules = content.toString('utf8')
    }
    else if (path === AGENT_CONFIG_JSON) {
      const parsed = tryParseJson(content.toString('utf8'))
      if (isRecord(parsed)) {
        for (const key of KEPT_OPENCODE_JSON_KEYS) {
          if (key in parsed) result.config[key] = parsed[key]
        }
      }
    }
    else {
      result.files[path] = content
    }
  }
  return result
}

export function globalAgentNames(): Set<string> {
  const { files, config } = sandboxAgentConfig()
  const names = Object.keys(files).flatMap(path => /^agents\/(.+)\.md$/.exec(path)?.[1] ?? [])
  for (const agents of [config.agent, config.agents]) {
    if (isRecord(agents)) names.push(...Object.keys(agents))
  }
  return new Set(names)
}
