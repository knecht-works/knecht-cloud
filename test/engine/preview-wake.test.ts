import { mkdirSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { createServer as createTcpServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, toNodeListener } from 'h3'
import { getSessionRow, makeProject, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { signIn } from '../helpers/login'
import type { MemberSummary } from '#server/stores/members'
import { sessionCheckoutDir } from '#server/utils/storage'

const site = vi.hoisted(() => ({ port: 0 }))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/ddev', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/ddev')>(),
  previewTargetPort: () => site.port,
}))

const { proxyRunPreview } = await import('#server/utils/preview-proxy')
const { archiveEnv, stopEnv } = await import('#server/daemon/envs')

let app: Server
let knecht: Server
let requests: string[]

const listen = (server: Server, port = 0) => new Promise<number>(resolve =>
  server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

beforeEach(async () => {
  requests = []
  app = createServer((req, res) => {
    requests.push(req.url!)
    // A maintenance page: the app answers, so it is ready whatever it says.
    res.writeHead(503, { 'content-type': 'text/html' }).end('<h1>the app</h1>')
  })
  // Reserved, but closed: the environment is up before its dev server listens.
  site.port = await listen(app)
  await new Promise(resolve => app.close(resolve))
})
afterEach(() => {
  app.close()
  knecht.close()
})

function get(port: number, sessionId: number, path: string, headers: Record<string, string>) {
  return new Promise<{ status: number, body: string }>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, headers: { host: `${sessionId}.preview.knecht.test`, ...headers } }, (res) => {
      let body = ''
      res.on('data', c => body += c)
      res.on('end', () => resolve({ status: res.statusCode!, body }))
    }).on('error', reject).end()
  })
}

// A tab that runs the scripts of the page it is served, on a clock a hundred times faster.
async function openTab(sessionId: number, member?: MemberSummary) {
  knecht = createServer(toNodeListener(createApp().use(event => proxyRunPreview(event, sessionId, { member, internal: false }))))
  const port = await listen(knecht)
  const tab = { body: '', loads: 0, polls: 0 }
  async function load() {
    tab.loads++
    const { body } = await get(port, sessionId, '/', { 'accept': 'text/html', 'sec-fetch-dest': 'document' })
    tab.body = body
    const text = {
      set textContent(value: string) {
        tab.body = value
      },
    }
    const script = /<script>(.*?)<\/script>/s.exec(body)?.[1]
    if (!script?.includes('fetch(')) return
    runInNewContext(script, {
      document: { title: '', querySelector: () => text },
      location: { reload: () => void load() },
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms / 100),
      fetch: async (path: string, init: { headers: Record<string, string> }) => {
        const res = await get(port, sessionId, path, { ...init.headers, 'accept': '*/*', 'sec-fetch-dest': 'empty' })
        tab.polls++
        return { status: res.status, json: async () => JSON.parse(res.body) }
      },
    })
  }
  await load()
  return tab
}

const starts = (sessionId: number) => sandbox.ops(sessionId).filter(op => op === 'start').length
const sleeping = () => makeSession(makeProject({ previewAccess: 'public' }), { envState: 'stopped', tier: 'preview' }).id

describe('the page a sleeping preview shows while it starts', () => {
  it('stays until the app answers and shows it then, without asking the app itself', async () => {
    const id = sleeping()
    const tab = await openTab(id)
    expect(tab.body).toContain('starting now')
    await vi.waitFor(() => expect(getSessionRow(id).envState).toBe('up'))

    const polled = tab.polls
    await vi.waitFor(() => expect(tab.polls).toBeGreaterThan(polled + 3))
    expect(tab.loads).toBe(1)

    await listen(app, site.port)
    await vi.waitFor(() => expect(tab.body).toContain('the app'), 5000)
    expect(tab.loads).toBe(2)
    expect(requests).toEqual(['/'])
  })

  it('does not wake a preview again that someone stops meanwhile, and says so', async () => {
    const id = sleeping()
    const tab = await openTab(id)
    await vi.waitFor(() => expect(getSessionRow(id).envState).toBe('up'))
    await stopEnv(id, { byHand: true })

    await vi.waitFor(() => expect(tab.body).toContain('not running'))
    const polled = tab.polls
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(tab).toMatchObject({ loads: 1, polls: polled })
    expect(starts(id)).toBe(1)
    expect(getSessionRow(id).envState).toBe('stopped')
  })

  it.each([
    { app: 'is not listening', behind: () => app },
    { app: 'is behind a forwarder that closes the connection', behind: () => createTcpServer(socket => socket.destroy()) },
  ])('says so in a tab and in the preview window when the app $app, and keeps their reload working', async ({ behind }) => {
    const id = makeSession(makeProject({ previewAccess: 'public' }), { envState: 'up', tier: 'preview' }).id
    knecht = createServer(toNodeListener(createApp().use(event => proxyRunPreview(event, id, { internal: false }))))
    const port = await listen(knecht)
    const upstream = behind()
    if (upstream !== app) await listen(upstream as Server, site.port)
    try {
      for (const dest of ['document', 'iframe']) {
        const page = await get(port, id, '/', { 'accept': 'text/html', 'sec-fetch-dest': dest })
        expect(page.status).toBe(503)
        expect(page.body).toContain('does not answer')
        expect(page.body).toContain('location.reload()')
      }
      const asset = await get(port, id, '/app.js', { 'accept': '*/*', 'sec-fetch-dest': 'script' })
      expect(asset.status).toBe(503)
      expect(asset.body).not.toContain('<html')
    }
    finally {
      upstream.close()
    }
  })

  it('ends when the start fails', async () => {
    const id = sleeping()
    sandbox.around = async (event, apply) => {
      if (event.op === 'start') throw new Error('ddev start exited with code 1')
      return apply()
    }
    const tab = await openTab(id)
    await vi.waitFor(() => expect(tab.body).toContain('not running'))
    expect(tab.loads).toBe(1)
  })

  it('keeps the visit of a preview that is being stopped when it is opened', async () => {
    const id = sleeping()
    let finishStop = () => {}
    sandbox.stacks.set(id, 'running')
    sandbox.around = async (event, apply) => {
      if (event.op === 'stop') await new Promise<void>(resolve => finishStop = resolve)
      return apply()
    }
    const stopping = stopEnv(id)
    const tab = await openTab(id)
    await vi.waitFor(() => expect(tab.polls).toBeGreaterThan(2))
    expect(tab.body).toContain('starting now')
    finishStop()
    await stopping
    await vi.waitFor(() => expect(getSessionRow(id).envState).toBe('up'))
    expect(starts(id)).toBe(1)
  })

  it.each([
    { archive: 'an archive by hand', byHand: true, ends: 'archived', page: 'was stopped' },
    { archive: 'an automatic archive', byHand: false, ends: 'up', page: 'starting now' },
  ])('opened during $archive, it ends $ends', async ({ byHand, ends, page }) => {
    const id = makeSession(makeProject({ previewAccess: 'public' }), { envState: 'stopped', tier: 'preview', wakeOnVisit: true }).id
    let finishArchive = () => {}
    sandbox.around = async (event, apply) => {
      if (event.op === 'remove') await new Promise<void>(resolve => finishArchive = resolve)
      return apply()
    }
    mkdirSync(join(sessionCheckoutDir(id), '.git'), { recursive: true })
    const archiving = archiveEnv(id, { byHand })
    const tab = await openTab(id, (await signIn()).member)
    await vi.waitFor(() => expect(sandbox.ops(id)).toContain('remove'))
    finishArchive()
    await archiving
    await vi.waitFor(() => expect(getSessionRow(id)).toMatchObject({ envState: ends, envOperation: null }))
    await vi.waitFor(() => expect(tab.body).toContain(page))
    expect(starts(id)).toBe(byHand ? 0 : 1)
  })
})
