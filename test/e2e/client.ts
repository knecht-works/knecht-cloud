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
}

// Preview hosts are wildcard subdomains a CI runner cannot resolve, so the preview origin
// travels in the Host header. node:http because fetch controls the Host header.
export function previewFetch(
  sessionId: number,
  opts: { label?: string, path?: string, cookie?: string, accept?: string, json?: unknown } = {},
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
          host: previewHostname(sessionId, base.host, opts.label),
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

export interface UploadedDump {
  name: string
  reading: boolean
  tables: { accounts: { name: string }[], other: { name: string }[], groups: { id: string, tables: { name: string }[] }[] } | null
}

/** An uploaded dump only waits: this sends it and answers once Knecht has read its tables. */
export async function uploadDump(client: E2eClient, projectId: number, file: string, body: BodyInit): Promise<UploadedDump> {
  await expectJson(await client.fetch(`/api/projects/${projectId}/dump?name=${encodeURIComponent(file)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body,
  }))
  const deadline = Date.now() + 60_000
  while (true) {
    const upload = await expectJson<UploadedDump>(await client.fetch(`/api/projects/${projectId}/dump/upload`))
    if (!upload.reading) return upload
    if (Date.now() > deadline) throw new Error(`Knecht is still reading ${file} after a minute`)
    await new Promise(r => setTimeout(r, 500))
  }
}

export async function importUploadedDump(client: E2eClient, projectId: number, tables: string[] = []): Promise<void> {
  await expectJson(await client.fetch(`/api/projects/${projectId}/dump/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tables }),
  }))
}
