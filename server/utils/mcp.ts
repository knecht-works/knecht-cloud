import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { mcpCatalogEntry } from '#shared/utils/mcp'
import type { McpServer } from '#server/db/schema'
import { effectiveMcpServers } from '#server/stores/mcp-servers'
import { decrypt } from '#server/utils/crypto'
import { mcpAccessToken } from '#server/utils/mcp-oauth'
import type { OpencodeMcpServer } from '#server/utils/opencode-config'

const PROBE_TIMEOUT_MS = 8000
const REMEMBER_MS = 5 * 60_000

// opencode substitutes {env:…} into the raw JSON text without escaping.
export const SAFE_HEADER_VALUE_RE = /^[\x20-\x21\x23-\x5B\x5D-\x7E]*$/

export interface ResolvedHeader {
  name: string
  value: string
  secret: boolean
}

export interface McpSetup {
  servers: Record<string, OpencodeMcpServer>
  env: Record<string, string>
  notices: string[]
}

export function mcpServerUrl(row: Pick<McpServer, 'catalogId' | 'url' | 'auth'>): string {
  const entry = mcpCatalogEntry(row.catalogId)
  if (!entry) return row.url!
  return row.auth === 'oauth' ? entry.oauthUrl ?? entry.url : entry.url
}

export async function mcpHeaders(row: McpServer): Promise<ResolvedHeader[]> {
  const headers = row.headers.map(h => h.value === null
    ? { name: h.name, value: decrypt(row.secretsEnc[h.name]!), secret: true }
    : { name: h.name, value: h.value, secret: false })
  const entry = mcpCatalogEntry(row.catalogId)
  if (entry && row.auth === 'token' && row.secretsEnc.token) {
    headers.push({ name: entry.token.header, value: `${entry.token.prefix}${decrypt(row.secretsEnc.token)}`, secret: true })
  }
  if (row.auth === 'oauth') headers.push({ name: 'Authorization', value: `Bearer ${await mcpAccessToken(row)}`, secret: true })
  return headers
}

class ProbeTimeout extends Error {}

async function probeMcpServer(url: string, headers: Record<string, string>): Promise<string[]> {
  try {
    return await listTools(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
  }
  catch (streamable) {
    if (streamable instanceof ProbeTimeout) throw streamable
    try {
      return await listTools(new SSEClientTransport(new URL(url), { requestInit: { headers } }))
    }
    catch {
      throw streamable
    }
  }
}

async function listTools(transport: Transport): Promise<string[]> {
  const client = new Client({ name: 'knecht', version: '1' })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProbeTimeout(`no answer within ${PROBE_TIMEOUT_MS / 1000}s`)), PROBE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([
      client.connect(transport).then(() => client.listTools()).then(r => r.tools.map(t => t.name)),
      timeout,
    ])
  }
  finally {
    clearTimeout(timer)
    await client.close().catch(() => {})
  }
}

interface McpCheck {
  startedAt: number
  tools: Promise<string[]>
}

const lastChecks = new Map<string, McpCheck>()

// updatedAt: saving a server again, even unchanged, asks for a fresh check. Hashed, so no secret stays in memory.
function checkKey(row: McpServer, url: string, headers: ResolvedHeader[]): string {
  return createHash('sha256').update(JSON.stringify([row.id, row.updatedAt, url, headers])).digest('hex')
}

export async function checkMcpServer(row: McpServer, url: string, headers: ResolvedHeader[]): Promise<string[]> {
  const key = checkKey(row, url, headers)
  const check: McpCheck = { startedAt: Date.now(), tools: probeMcpServer(url, Object.fromEntries(headers.map(h => [h.name, h.value]))) }
  for (const [k, c] of lastChecks) if (isStale(c)) lastChecks.delete(k)
  if (!lastChecks.has(key)) lastChecks.set(key, check)
  await check.tools.catch(() => {})
  const last = lastChecks.get(key)
  if (!last || last.startedAt <= check.startedAt) lastChecks.set(key, check)
  return check.tools
}

function isStale(check: McpCheck): boolean {
  return Date.now() - check.startedAt > REMEMBER_MS
}

// A turn uses the last known answer and refreshes it for the next one, instead of waiting for every server.
async function assertAvailable(row: McpServer, url: string, headers: ResolvedHeader[]): Promise<void> {
  const last = lastChecks.get(checkKey(row, url, headers))
  const check = checkMcpServer(row, url, headers)
  if (!last || isStale(last)) {
    await check
    return
  }
  check.catch(() => {})
  try {
    await last.tools
  }
  catch (e) {
    const seconds = Math.round((Date.now() - last.startedAt) / 1000)
    throw new Error(`${(e as Error).message} (checked ${seconds}s ago, and now again for the next turn)`, { cause: e })
  }
}

function envName(serverName: string, index: number): string {
  return `KNECHT_MCP_${serverName.toUpperCase().replace(/-/g, '_')}_${index}`
}

// An unreachable server is left out: opencode would otherwise wait for it on every start.
export async function prepareMcp(projectId: number): Promise<McpSetup> {
  const setups = await Promise.all(effectiveMcpServers(projectId).map(async (row) => {
    const setup: McpSetup = { servers: {}, env: {}, notices: [] }
    try {
      const url = mcpServerUrl(row)
      const headers = await mcpHeaders(row)
      if (headers.some(h => !SAFE_HEADER_VALUE_RE.test(h.value))) throw new Error('a header value contains a quote, a backslash or a control character')
      await assertAvailable(row, url, headers)
      const config: Record<string, string> = {}
      headers.forEach((h, i) => {
        if (!h.secret) {
          config[h.name] = h.value
          return
        }
        const name = envName(row.name, i)
        setup.env[name] = h.value
        config[h.name] = `{env:${name}}`
      })
      setup.servers[row.name] = { type: 'remote', url, headers: config, oauth: false, enabled: true }
    }
    catch (e) {
      setup.notices.push(`The MCP server "${row.name}" is unavailable, so this turn runs without it: ${(e as Error).message}`)
    }
    return setup
  }))
  // Merged in list order, not as the probes finish: another order in opencode.json restarts the warm agent server.
  return {
    servers: Object.assign({}, ...setups.map(s => s.servers)),
    env: Object.assign({}, ...setups.map(s => s.env)),
    notices: setups.flatMap(s => s.notices),
  }
}
