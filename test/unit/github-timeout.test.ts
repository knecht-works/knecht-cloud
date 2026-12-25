import { generateKeyPairSync } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
vi.mock('#server/utils/github-credentials', () => ({ githubAppCredentials: () => ({ appId: '1', privateKey }) }))

const { createIssueComment, getInstallationClient, getInstallationToken, listAppRepositories, listRepoBranches } = await import('#server/utils/github-app')

const NO_ANSWER = 'GitHub sent nothing for 15 seconds'
const WAIT = { timeout: 15_000, interval: 5 }
const realFetch = globalThis.fetch

let received: string[] = []
let chunksRead = 0
// Returns true when it takes over the answer, also by never sending one.
let intercept: (req: IncomingMessage, res: ServerResponse) => boolean

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers }).end(JSON.stringify(body))
}

const server = createServer((req, res) => {
  req.resume()
  received.push(`${req.method} ${req.url!.split('?')[0]}`)
  if (intercept(req, res)) return
  if (req.url!.endsWith('/installation')) {
    const repo = req.url!.split('/')[3]!
    return json(res, 200, { id: Number(repo.replace(/\D/g, '')) })
  }
  if (req.url!.endsWith('/access_tokens')) return json(res, 201, { token: 't', expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: {} })
  if (req.method === 'POST') return json(res, 201, { html_url: 'https://github.com/comment' })
  json(res, 200, [{ name: 'main' }])
})

const receivedTimes = (request: string) => received.filter(r => r === request).length
const arrived = (request: string, times = 1) => vi.waitUntil(() => receivedTimes(request) >= times, WAIT)
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000)
const outcome = (p: Promise<unknown>) => p.then(value => ({ value }), (error: Error) => ({ error: error.message }))

vi.setConfig({ testTimeout: 30_000 })

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const res = await realFetch(url.replace('https://api.github.com', base), init)
    const counted = res.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        chunksRead++
        out.enqueue(chunk)
      },
    }))
    return Object.defineProperty(new Response(counted, res), 'url', { value: res.url })
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  server.closeAllConnections()
  server.close()
})

beforeEach(() => {
  received = []
  chunksRead = 0
  intercept = () => false
})

describe('a GitHub request without an answer', () => {
  it('gives its place to other repositories', async () => {
    await listRepoBranches('acme', 'app1')
    await listRepoBranches('acme', 'app2')
    received = []
    intercept = req => req.url!.startsWith('/repos/acme/app1/')
    const stuck = Array.from({ length: 10 }, () => outcome(listRepoBranches('acme', 'app1')))
    await arrived('GET /repos/acme/app1/branches', 10)

    const other = listRepoBranches('acme', 'app2')
    await seconds(15)

    await expect(other).resolves.toEqual(['main'])
    expect(await Promise.all(stuck)).toEqual(Array.from({ length: 10 }, () => ({ error: NO_ANSWER })))
  })

  it('is not repeated, so a comment cannot be posted twice', async () => {
    intercept = req => req.url!.endsWith('/comments')
    const comment = outcome(createIssueComment('acme', 'app3', 1, 'Done'))
    await arrived('POST /repos/acme/app3/issues/1/comments')
    await seconds(15)

    expect(await comment).toEqual({ error: NO_ANSWER })
    expect(receivedTimes('POST /repos/acme/app3/issues/1/comments')).toBe(1)
  })

  it('does not keep other repositories from getting a token', async () => {
    intercept = req => req.url!.endsWith('/installations/4/access_tokens')
    const stuck = outcome(getInstallationToken('acme', 'app4'))
    await arrived('POST /app/installations/4/access_tokens')
    const other = getInstallationToken('acme', 'app5')
    await seconds(15)

    await expect(other).resolves.toBe('t')
    expect(await stuck).toEqual({ error: NO_ANSWER })

    intercept = () => false
    await expect(getInstallationToken('acme', 'app4')).resolves.toBe('t')
  })

  it('stops when the caller aborts', async () => {
    const octokit = await getInstallationClient('acme', 'app6')
    intercept = req => req.url!.endsWith('/branches')
    const caller = new AbortController()
    const call = outcome(octokit.rest.repos.listBranches({ owner: 'acme', repo: 'app6', request: { signal: caller.signal } }))
    await arrived('GET /repos/acme/app6/branches')
    caller.abort(new DOMException('Not needed any more', 'AbortError'))

    expect(await call).toEqual({ error: 'Not needed any more' })
  })
})

describe('a GitHub answer that takes long', () => {
  it('fails when it stops halfway, instead of passing for a complete one', async () => {
    let readBefore: number | undefined
    intercept = (req, res) => {
      if (!req.url!.includes('/branches')) return false
      readBefore = chunksRead
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).write('[{"name":')
      return true
    }
    const call = outcome(listRepoBranches('acme', 'app7'))
    await vi.waitUntil(() => readBefore !== undefined && chunksRead > readBefore, WAIT)
    await seconds(15)

    expect(await call).toEqual({ error: NO_ANSWER })
  })

  it('arrives in full as long as it keeps coming', async () => {
    let answer!: ServerResponse
    intercept = (req, res) => {
      if (!req.url!.includes('/branches')) return false
      answer = res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      answer.write('[')
      return true
    }
    const call = outcome(listRepoBranches('acme', 'app8'))
    await arrived('GET /repos/acme/app8/branches')
    for (const part of ['{"name":', '"main"', '},{"name"', ':"next"', '}']) {
      const before = chunksRead
      answer.write(part)
      await vi.waitUntil(() => chunksRead > before, WAIT)
      await seconds(8)
    }
    answer.end(']')

    expect(await call).toEqual({ value: ['main', 'next'] })
  })

  it('lists the repositories of an installation', async () => {
    intercept = (req, res) => {
      if (req.url!.split('?')[0] === '/app/installations') json(res, 200, [{ id: 10 }])
      else if (req.url!.startsWith('/installation/repositories')) json(res, 200, { total_count: 1, repositories: [{ full_name: 'acme/app10' }] })
      else return false
      return true
    }

    expect((await listAppRepositories()).map(r => r.full_name)).toEqual(['acme/app10'])
  })

  it('has the whole time for each page of a list', async () => {
    const pages: (() => void)[] = []
    intercept = (req, res) => {
      if (!req.url!.includes('/branches')) return false
      const page = pages.length + 1
      const link = page < 3 ? { link: `<https://api.github.com/repos/acme/app9/branches?page=${page + 1}>; rel="next"` } : {}
      pages.push(() => json(res, 200, [{ name: `b${page}` }], link as Record<string, string>))
      return true
    }
    const call = outcome(listRepoBranches('acme', 'app9'))
    for (let page = 1; page <= 3; page++) {
      await arrived('GET /repos/acme/app9/branches', page)
      await seconds(8)
      pages[page - 1]!()
    }

    expect(await call).toEqual({ value: ['b1', 'b2', 'b3'] })
  })
})
