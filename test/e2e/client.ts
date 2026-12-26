import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { previewHostname } from '#shared/utils/preview-host'
import type { UrlMode } from '#server/daemon/ddev'

export const BASE_URL = (process.env.KNECHT_E2E_BASE_URL ?? 'http://lvh.me:3333').replace(/\/+$/, '')

export interface E2eClient {
  fetch: (path: string, init?: RequestInit) => Promise<Response>
  login: string
  cookie: string
}

export async function login(): Promise<E2eClient> {
  const secret = process.env.KNECHT_TEST_AUTH
  if (!secret) {
    throw new Error('Set KNECHT_TEST_AUTH to the dev-login secret of the target instance (and KNECHT_E2E_BASE_URL to its origin)')
  }
  const res = await fetch(`${BASE_URL}/_test/login?secret=${encodeURIComponent(secret)}`)
  if (!res.ok) {
    throw new Error(`Dev login at ${BASE_URL}/_test/login failed: ${res.status} ${res.statusText}`)
  }
  const cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const { login } = await res.json() as { login: string }
  return {
    login,
    cookie,
    fetch: (path, init = {}) => fetch(`${BASE_URL}${path}`, {
      ...init,
      headers: { cookie, ...init.headers },
    }),
  }
}

export interface PreviewResponse {
  status: number
  body: string
  location?: string
  setCookie: string[]
  contentType: string
}

// Preview hosts are wildcard subdomains a CI runner cannot resolve, so the preview origin
// travels in the Host header. node:http because fetch controls the Host header.
export function previewFetch(
  sessionId: number,
  opts: { label?: string, host?: string, path?: string, cookie?: string, accept?: string, json?: unknown } = {},
): Promise<PreviewResponse> {
  const base = new URL(BASE_URL)
  const https = base.protocol === 'https:'
  const body = opts.json === undefined ? null : JSON.stringify(opts.json)
  return new Promise((resolve, reject) => {
    const req = (https ? httpsRequest : httpRequest)(
      {
        hostname: base.hostname,
        port: base.port || (https ? 443 : 80),
        method: body === null ? 'GET' : 'POST',
        path: opts.path ?? '/',
        headers: {
          host: opts.host ?? previewHostname(sessionId, base.host, opts.label),
          accept: opts.accept ?? 'text/html',
          ...(opts.cookie ? { cookie: opts.cookie } : {}),
          ...(body === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        // A connection dropped mid-body errors on the RESPONSE stream, not the request.
        res.on('error', reject)
        res.on('data', c => chunks.push(c))
        res.on('end', () => resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString(),
          location: res.headers.location,
          setCookie: res.headers['set-cookie'] ?? [],
          contentType: res.headers['content-type'] ?? '',
        }))
      },
    )
    req.on('error', reject)
    req.end(body ?? undefined)
  })
}

export async function expectJson<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.url} -> ${res.status}: ${await res.text()}`)
  return await res.json() as T
}

interface RepoData {
  repoProvider: string
  repoId: string
  owner: string
  name: string
  fullName: string
  private: boolean
  defaultBranch: string
}

export async function connectFixture(client: E2eClient, fullName: string): Promise<{ projectId: number, own: boolean, defaultBranch: string, urlMode?: UrlMode }> {
  const repos = await expectJson<RepoData[]>(await client.fetch('/api/github/repos'))
  const repo = repos.find(r => r.fullName === fullName)
  if (!repo) {
    throw new Error(`The instance's GitHub App is not installed on ${fullName}; install it on the fixture repo.`)
  }

  const { repoProvider, repoId, owner, name, defaultBranch } = repo
  const created = await client.fetch('/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ repoProvider, repoId, owner, name, fullName, defaultBranch, private: repo.private }),
  })
  if (created.status === 409) {
    const projects = await expectJson<{ id: number, fullName: string }[]>(await client.fetch('/api/projects'))
    const existing = projects.find(p => p.fullName === fullName)?.id
    if (!existing) throw new Error(`Project create for ${fullName} conflicted but the project is not listed`)
    return { projectId: existing, own: false, defaultBranch }
  }
  const project = await expectJson<{ id: number, urlMode: UrlMode }>(created)
  return { projectId: project.id, own: true, defaultBranch, urlMode: project.urlMode }
}

export interface E2eTerminal {
  type: (line: string) => void
  output: () => string
  close: () => Promise<void>
}

export async function openTerminal(client: E2eClient, sessionId: number, service: string): Promise<E2eTerminal> {
  // Node's WebSocket takes headers, the DOM type does not know them.
  const init = { headers: { cookie: client.cookie } } as unknown as string[]
  const socket = new WebSocket(`${BASE_URL.replace(/^http/, 'ws')}/api/sessions/${sessionId}/terminal?service=${service}`, init)
  socket.binaryType = 'arraybuffer'
  let output = ''
  const decoder = new TextDecoder()
  // Input sent before the prompt has no shell to go to yet.
  await new Promise<void>((resolve, reject) => {
    socket.onmessage = (e) => {
      output += decoder.decode(e.data as ArrayBuffer, { stream: true })
      resolve()
    }
    socket.onclose = () => reject(new Error(`The ${service} terminal of session ${sessionId} did not open`))
  })
  return {
    type: line => socket.send(JSON.stringify({ t: 'i', d: `${line}\r` })),
    output: () => output,
    close: () => new Promise((resolve) => {
      socket.onclose = () => resolve()
      socket.close()
    }),
  }
}

// The log endpoint is an SSE stream whose first `log` event carries the whole log so far.
export async function readLog(client: E2eClient, runId: number): Promise<string> {
  const res = await client.fetch(`/api/runs/${runId}/log`)
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) return ''
    buffer += decoder.decode(value, { stream: true })
    const event = buffer.match(/event: log\ndata: (.*)\n\n/)
    if (event) {
      await reader.cancel()
      return JSON.parse(event[1]!) as string
    }
  }
}
