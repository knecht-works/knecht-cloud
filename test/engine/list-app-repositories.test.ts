import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { saveGithubAppCredentials } = await import('#server/utils/github-credentials')
const { GIT_PROVIDERS } = await import('#server/git')

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

saveGithubAppCredentials({ appId: 1, clientId: 'c', clientSecret: 's', privateKey })

interface Repo { id: number, updated_at: string }
let installations: { id: number, suspended?: boolean, broken?: boolean, repos: Repo[] }[]
let onRepoPage: (() => void) | undefined

const repos = (installation: number, count: number): Repo[] => Array.from({ length: count }, (_, i) => ({
  id: installation * 10_000 + i,
  updated_at: new Date(Date.UTC(2026, 0, 1) - (installation * 10_000 + i) * 1000).toISOString(),
}))
const ids = (list: Repo[]) => list.map(r => String(r.id))
const listedIds = async () => (await GIT_PROVIDERS.github.listRepos()).map(r => r.repoId)

function fakeGithub(input: string | URL, init?: RequestInit): Response {
  const url = new URL(input)
  if (url.host !== 'api.github.com') throw new Error(`Unexpected request to ${url}`)
  const perPage = Math.min(100, Number(url.searchParams.get('per_page') ?? 30))
  const page = Number(url.searchParams.get('page') ?? 1)
  const slice = <T>(all: T[]) => all.slice((page - 1) * perPage, page * perPage)
  const headers = (total: number): Record<string, string> => {
    if (page * perPage >= total) return {}
    url.searchParams.set('page', String(page + 1))
    return { link: `<${url}>; rel="next"` }
  }

  if (url.pathname === '/app/installations') {
    return Response.json(slice(installations.map(({ id, suspended }) => ({ id, suspended_at: suspended ? '2026-01-01T00:00:00Z' : null }))), { headers: headers(installations.length) })
  }
  const tokenFor = url.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/)?.[1]
  if (tokenFor) {
    if (installations.find(i => i.id === Number(tokenFor))?.suspended) {
      return Response.json({ message: 'This installation has been suspended' }, { status: 403 })
    }
    return Response.json({ token: `token-${tokenFor}`, expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: {}, repository_selection: 'all' }, { status: 201 })
  }
  if (url.pathname === '/installation/repositories') {
    const id = Number(new Headers(init?.headers).get('authorization')?.match(/token-(\d+)/)?.[1])
    const { broken, repos: all } = installations.find(i => i.id === id)!
    // Not a 5xx: Octokit repeats those for 14 seconds.
    if (broken) return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
    const body = {
      total_count: all.length,
      repositories: slice(all).map(r => ({ ...r, name: `repo-${r.id}`, full_name: `org/repo-${r.id}`, owner: { login: 'org' } })),
    }
    const response = Response.json(body, { headers: headers(all.length) })
    onRepoPage?.()
    return response
  }
  return Response.json({ message: `No fake for ${url}` }, { status: 404 })
}

beforeEach(() => {
  onRepoPage = undefined
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) =>
    Object.defineProperty(fakeGithub(input, init), 'url', { value: String(input) }))
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the repositories offered in the picker', () => {
  it('are all of them, last updated first, across pages and installations', async () => {
    installations = [
      { id: 1, repos: repos(1, 250) },
      { id: 2, repos: [] },
      ...Array.from({ length: 110 }, (_, i) => ({ id: i + 3, repos: repos(i + 3, 1) })),
    ]
    expect(await listedIds()).toEqual(installations.flatMap(i => ids(i.repos)))
  })

  it('appear once when a repository is added while the pages load', async () => {
    const existing = repos(1, 250)
    installations = [{ id: 1, repos: existing }]
    onRepoPage = () => {
      onRepoPage = undefined
      installations[0]!.repos = [{ id: 1, updated_at: '2020-01-01T00:00:00Z' }, ...existing]
    }
    const listed = await listedIds()
    expect(new Set(listed).size).toBe(listed.length)
    expect(listed).toEqual(expect.arrayContaining(ids(existing)))
  })

  it('leave out a suspended installation and keep the others', async () => {
    installations = [{ id: 201, suspended: true, repos: repos(201, 3) }, { id: 202, repos: repos(202, 3) }]
    expect(await listedIds()).toEqual(ids(installations[1]!.repos))
  })

  it('fail with GitHub\'s reason when one installation cannot be read', async () => {
    installations = [{ id: 204, repos: repos(204, 3) }, { id: 205, broken: true, repos: repos(205, 3) }]
    await expect(listedIds()).rejects.toThrow('Resource not accessible by integration')
  })

  it('fail with GitHub\'s reason when every installation is suspended', async () => {
    installations = [{ id: 203, suspended: true, repos: repos(203, 3) }]
    await expect(listedIds()).rejects.toThrow('This installation has been suspended')
  })
})
