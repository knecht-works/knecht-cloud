import { Agent, createServer, request, type IncomingMessage, type RequestOptions, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, toNodeListener } from 'h3'
import { sandbox } from '../helpers/fakes/sandbox'
import { makeMember, makeProject, makeSession } from '../helpers/db'

const upstream = vi.hoisted(() => ({ port: 0 }))
const user = vi.hoisted(() => ({ id: 0 }))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/ddev', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/ddev')>(),
  previewTargetPort: () => upstream.port,
  readDdevHosts: () => ({ primary: 'rotax.ddev.site', all: ['rotax.ddev.site'] }),
}))
vi.mock('#imports', () => ({ getUserSession: async () => ({ user }), clearUserSession: async () => {} }))

const { proxyRunPreview } = await import('#server/utils/preview-proxy')
const { proxyRunService } = await import('#server/utils/ide-proxy')
const { getMember } = await import('#server/stores/members')

makeMember('abort-tester')
user.id = getMember('abort-tester')!.id

const HTML = '<html><head></head><body>hello</body></html>'
let site: Server
let proxy: Server
let sessionId: number
let siteSockets: Set<Socket>
let siteRequests: string[]
let fellThrough: string[]
let appErrors: unknown[]
let beforeProxy: () => Promise<void>
let finishWrite: () => void
let writeFinished: Promise<string>

function answer(req: IncomingMessage, res: ServerResponse) {
  siteRequests.push(`${req.method} ${req.url}`)
  switch (req.url) {
    case '/silent': return
    case '/stream':
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: hi\n\n')
      return
    case '/half-page':
      res.writeHead(200, { 'content-type': 'text/html' })
      res.write('<html><head>')
      return
    case '/download':
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 50e6 })
      res.end(Buffer.alloc(50e6))
      return
    case '/write':
      req.resume().on('end', () => {
        writeFinished = new Promise((resolve) => {
          res.on('close', () => resolve(res.writableFinished ? 'finished' : 'cut off'))
          finishWrite = () => res.end('saved')
        })
      })
      return
    case '/empty':
      res.writeHead(204).end()
      return
    case '/unchanged':
      res.writeHead(304, { etag: '"1"' }).end()
      return
    default:
      res.writeHead(200, { 'content-type': 'text/html', 'content-length': HTML.length })
      res.end(HTML)
  }
}

const listen = (server: Server) => new Promise<number>(resolve =>
  server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

const targets = {
  'preview': () => proxyRunPreview,
  'preview in rewrite mode': () => proxyRunPreview,
  'service': () => (event: Parameters<typeof proxyRunPreview>[0], id: number) =>
    proxyRunService(event, id, { label: 'mailpit', container: 'web', port: upstream.port }),
}

let proxyPort: number
let browser: Agent
const options = (path: string, method = 'GET'): RequestOptions =>
  ({ host: '127.0.0.1', port: proxyPort, path, method, agent: browser, headers: { host: `${sessionId}.preview.knecht.test`, accept: 'text/html' } })

function fetchPath(path: string, method = 'GET'): Promise<{ status: number, body: string, complete: boolean }> {
  return new Promise((resolve, reject) => {
    request(options(path, method), (res) => {
      let body = ''
      res.on('data', c => body += c)
      res.on('error', () => {})
      res.on('close', () => resolve({ status: res.statusCode!, body, complete: res.complete }))
    }).on('error', reject).end()
  })
}

const siteReached = (path: string) => vi.waitFor(() => expect(siteRequests.some(r => r.endsWith(path))).toBe(true))
const upstreamReleased = () => vi.waitFor(() => expect(siteSockets.size).toBe(0), { timeout: 2000 })

describe.each(Object.entries(targets))('%s proxy when the client leaves', (name, target) => {
  beforeEach(async () => {
    siteSockets = new Set()
    siteRequests = []
    fellThrough = []
    appErrors = []
    beforeProxy = async () => {}
    writeFinished = Promise.resolve('never sent')
    sandbox.reset()
    browser = new Agent({ keepAlive: true })
    site = createServer(answer).on('connection', (socket) => {
      siteSockets.add(socket)
      socket.on('close', () => siteSockets.delete(socket)).on('error', () => {})
    })
    upstream.port = await listen(site)
    sessionId = makeSession(makeProject(), {
      envState: 'up', tier: 'preview', previewHosts: ['rotax.ddev.site'],
      urlMode: name === 'preview in rewrite mode' ? 'rewrite' : 'env',
    }).id
    const app = createApp({ onError: error => void appErrors.push(error) })
      .use(async (event) => {
        await beforeProxy()
        return target()(event, sessionId, undefined, false)
      })
      .use((event) => {
        fellThrough.push(event.path)
        return 'dashboard'
      })
    proxy = createServer(toNodeListener(app))
    proxyPort = await listen(proxy)
  })
  afterEach(() => {
    browser.destroy()
    for (const server of [proxy, site]) {
      server.closeAllConnections()
      server.close()
    }
  })

  // The dashboard's own routes come after the proxy and do not check the login on a preview host.
  const leftQuietly = () => {
    expect(fellThrough).toEqual([])
    expect(appErrors).toEqual([])
    expect(sandbox.ops()).not.toContain('forget-preview')
  }

  it('before the site answers', async () => {
    const client = request(options('/silent')).on('error', () => {})
    client.end()
    await siteReached('/silent')
    client.destroy()
    await upstreamReleased()
    leftQuietly()
  })

  it('before the request reaches the site', async () => {
    const entered = Promise.withResolvers<true>()
    const gate = Promise.withResolvers<undefined>()
    beforeProxy = () => {
      entered.resolve(true)
      return gate.promise
    }
    const client = request(options('/silent')).on('error', () => {})
    client.end()
    await entered.promise
    client.destroy()
    await vi.waitFor(async () => expect(await new Promise(resolve => proxy.getConnections((_e, n) => resolve(n)))).toBe(0))
    gate.resolve(undefined)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(siteRequests).toEqual([])
    leftQuietly()
  })

  it.each(['/stream', '/download'])('during %s', async (path) => {
    await new Promise<void>((resolve) => {
      const client = request(options(path), (res) => {
        res.on('error', () => {}).once('data', () => {
          client.destroy()
          resolve()
        })
      }).on('error', () => {})
      client.end()
    })
    await upstreamReleased()
    leftQuietly()
  })

  it('while a page is being collected', async () => {
    const client = request(options('/half-page')).on('error', () => {})
    client.end()
    await siteReached('/half-page')
    await new Promise(resolve => setTimeout(resolve, 50))
    client.destroy()
    await upstreamReleased()
    leftQuietly()
  })

  it('but lets the site finish a write', async () => {
    const client = request(options('/write', 'POST')).on('error', () => {})
    client.end('data')
    await siteReached('/write')
    client.destroy()
    await new Promise(resolve => setTimeout(resolve, 100))
    finishWrite()
    expect(await writeFinished).toBe('finished')
    expect(fellThrough).toEqual([])
    expect(appErrors).toEqual([])
  })

  it('and keeps the connection to the site for requests that finish', async () => {
    expect(await fetchPath('/')).toMatchObject({ status: 200, body: expect.stringContaining('hello'), complete: true })
    const [first] = siteSockets
    expect(await fetchPath('/', 'HEAD')).toMatchObject({ status: 200, body: '', complete: true })
    expect(await fetchPath('/empty')).toMatchObject({ status: 204, complete: true })
    expect(await fetchPath('/unchanged')).toMatchObject({ status: 304, complete: true })
    expect(await fetchPath('/')).toMatchObject({ status: 200, body: expect.stringContaining('hello') })
    expect([...siteSockets]).toEqual([first])
  })
})
