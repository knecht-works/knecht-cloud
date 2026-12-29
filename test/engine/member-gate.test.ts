import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, createRouter, defineEventHandler, toNodeListener, type H3Event } from 'h3'
import wsAdapter from 'crossws/adapters/node'
import { makeProject, makeSession } from '../helpers/db'
import { revokedLogin, signIn } from '../helpers/login'
import { previewAuthToken } from '#server/utils/preview-fetch'
import { devServerLabel } from '#server/utils/dev-origin'
import sessionRoute from '../../node_modules/nuxt-auth-utils/dist/runtime/server/api/session.get.js'
import sessionPlugin from '../../node_modules/nuxt-auth-utils/dist/runtime/server/plugins/ws.js'

const tool = vi.hoisted(() => ({ port: 0 }))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
vi.mock('#server/daemon/sandbox', async importOriginal => ({
  ...await import('../helpers/fakes/sandbox').then(m => m.module(importOriginal as never)),
  exposedPorts: async () => [{ service: 'mailpit', container: 'mailpit', port: tool.port }],
}))
vi.mock('#server/daemon/ddev', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/ddev')>(),
  previewTargetPort: () => tool.port,
}))

const auth = (await import('#server/middleware/auth')).default
const preview = (await import('#server/middleware/preview')).default
const terminal = (await import('#server/api/sessions/[id]/terminal')).default
const signInRoutes = {
  '/auth/password': (await import('#server/routes/auth/password.post')).default,
  '/auth/invite/:token': (await import('#server/routes/auth/invite/[token].post')).default,
  '/auth/reset/:token': (await import('#server/routes/auth/reset/[token].post')).default,
}
const mcpSignIn = (await import('#server/routes/auth/mcp/[id].get')).default
const { wrapWebsocketResolve } = await import('#server/utils/ide-proxy')
const { shareSession } = await import('#server/utils/preview-share')

let knecht: Server
let upstream: Server
let port: number
let sessionId: number
let seen: { method: string, url: string, headers: IncomingHttpHeaders }[]
let contentType: string | undefined

const listen = (server: Server) => new Promise<number>(resolve =>
  server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

beforeAll(async () => {
  upstream = createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers })
    if (contentType) res.setHeader('content-type', contentType)
    res.setHeader('set-cookie', 'CraftSessionId=a; Path=/')
    res.end('the tool')
  })
  tool.port = await listen(upstream)
  const router = createRouter()
    .get('/api/_auth/session', sessionRoute)
    .delete('/api/_auth/session', defineEventHandler(() => ({ loggedOut: true })))
    .get('/api/members', defineEventHandler(() => 'members'))
    .get('/auth/mcp/:id', mcpSignIn)
    .use('/api/sessions/:id/terminal', terminal)
  for (const [path, handler] of Object.entries(signInRoutes)) router.post(path, handler)
  // Registered by nuxt-auth-utils in the real server: it opens a session on every request, before any middleware.
  let onRequest: (event: H3Event) => Promise<void>
  sessionPlugin({ hooks: { hook: (_name: string, fn: typeof onRequest) => void (onRequest = fn) } } as never)
  const app = createApp({ onRequest: event => onRequest(event) }).use(auth).use(preview).use(router)
  wrapWebsocketResolve(app as unknown as Parameters<typeof wrapWebsocketResolve>[0])
  knecht = createServer(toNodeListener(app))
  knecht.on('upgrade', wsAdapter(app.websocket as Parameters<typeof wsAdapter>[0]).handleUpgrade)
  port = await listen(knecht)
})
afterAll(() => {
  for (const server of [knecht, upstream]) {
    server.closeAllConnections()
    server.close()
  }
})
beforeEach(() => {
  seen = []
  contentType = undefined
  sessionId = makeSession(makeProject(), { envState: 'up', tier: 'preview', previewHosts: ['site.ddev.site'] }).id
})

const host = (label?: string) => `${label ? `${label}--` : ''}${sessionId}.preview.knecht.test`

interface Call { host?: string, method?: string, path?: string, headers?: Record<string, string | undefined> }

function send(call: Call): Promise<{ status: number, headers: IncomingHttpHeaders, body: string }> {
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(Object.entries({ host: call.host ?? 'knecht.test', ...call.headers }).filter(([, v]) => v !== undefined)) as Record<string, string>
    const req = request({ host: '127.0.0.1', port, path: call.path ?? '/', method: call.method ?? 'GET', headers, timeout: 3000 }, (res) => {
      let body = ''
      res.on('data', c => body += c)
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    })
    req.on('upgrade', (res, socket) => {
      socket.destroy()
      resolve({ status: res.statusCode!, headers: res.headers, body: '' })
    })
    req.on('timeout', () => req.destroy(new Error('no answer')))
    req.on('error', reject)
    req.end()
  })
}

const upgrade = (call: Call) => send({
  ...call,
  headers: { 'connection': 'Upgrade', 'upgrade': 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...call.headers },
})

describe('a login from before a password change', () => {
  it('is no login for the API, and the app is told so', async () => {
    const { cookie } = await revokedLogin()
    expect((await send({ path: '/api/members', headers: { cookie } })).status).toBe(401)
    expect((await send({ path: '/api/_auth/session', headers: { cookie } })).body).toBe('{}')
    expect((await send({ path: '/api/_auth/session', method: 'DELETE', headers: { cookie } })).body).toContain('loggedOut')

    const current = await signIn()
    expect((await send({ path: '/api/members', headers: { cookie: current.cookie } })).body).toBe('members')
    expect((await send({ path: '/api/_auth/session', headers: { cookie: current.cookie } })).body).toContain(current.member.login)
  })

  it('cannot be told to the app through a header, which the check does not read', async () => {
    const revoked = await revokedLogin()
    const current = await signIn()
    const res = await send({ path: '/api/_auth/session', headers: { 'cookie': current.cookie, 'x-nuxt-session-session': revoked.cookie.split('=')[1] } })
    expect(res.body).toContain(current.member.login)
  })

  it('does not make an owner outside /api either', async () => {
    const revoked = await revokedLogin({ isOwner: true })
    expect((await send({ path: '/auth/mcp/999999', headers: { cookie: revoked.cookie } })).status).toBe(401)

    const plain = await signIn()
    expect((await send({ path: '/auth/mcp/999999', headers: { cookie: plain.cookie } })).status).toBe(403)
    const owner = await signIn({ isOwner: true })
    expect((await send({ path: '/auth/mcp/999999', headers: { cookie: owner.cookie } })).status).toBe(404)
  })

  it.each(['', 'ide', 'mailpit'])('leads to the login page on the preview host "%s"', async (label) => {
    const { cookie } = await revokedLogin()
    const page = await send({ host: host(label), path: '/inbox?page=2', headers: { cookie, accept: 'text/html' } })
    expect(page.status).toBe(302)
    expect(page.headers.location).toBe('http://knecht.test/login')
    expect(page.headers['set-cookie']?.join()).toContain(`knecht-redirect=${encodeURIComponent(`http://${host(label)}/inbox?page=2`)}`)
    expect((await send({ host: host(label), headers: { cookie, accept: '*/*' } })).status).toBe(401)
    expect(seen).toEqual([])
  })
})

it.each(['', 'mailpit'])('a cookie set by what runs on the preview host "%s" reaches the browser', async (label) => {
  const res = await send({ host: host(label), headers: { cookie: (await signIn()).cookie } })
  expect(res.headers['set-cookie']).toEqual(['CraftSessionId=a; Path=/'])
})

describe('a write to a tool', () => {
  const write = async (label: string, headers: Record<string, string>) =>
    send({ host: host(label), method: 'POST', headers: { cookie: (await signIn()).cookie, ...headers } })

  // The member's cookie goes along: the previews are the same site as the tools.
  it('is refused from a page of another host, like a preview', async () => {
    for (const origin of [`http://${host()}`, 'http://knecht.test', 'http://evil.example', 'null']) {
      expect((await write('mailpit', { origin })).status).toBe(403)
      expect((await write('ide', { origin })).status).toBe(403)
    }
    expect(seen).toEqual([])
  })

  it('works from the tool itself and from a client that is no browser', async () => {
    expect((await write('mailpit', { origin: `http://${host('mailpit')}` })).body).toBe('the tool')
    expect((await write('mailpit', {})).body).toBe('the tool')
    // A form of a tool that hides its referrer.
    expect((await write('mailpit', { 'origin': 'null', 'sec-fetch-site': 'same-origin' })).body).toBe('the tool')
    expect((await write('mailpit', { 'origin': 'null', 'sec-fetch-site': 'same-site' })).status).toBe(403)
    expect(seen.map(r => r.method)).toEqual(['POST', 'POST', 'POST'])
  })
})

it.each(Object.keys(signInRoutes))('a preview cannot sign a visitor in through %s', async (path) => {
  expect((await send({ path, method: 'POST', headers: { origin: `http://${host()}` } })).status).toBe(403)
  expect((await send({ path, method: 'POST', headers: { origin: 'http://knecht.test' } })).status).toBe(400)
})

describe('what a previewed project or tool gets to see', () => {
  it.each(['', 'mailpit'])('is its own cookies and none that Knecht sets for all hosts, on the host "%s"', async (label) => {
    const { cookie } = await signIn()
    await send({ host: host(label), headers: { cookie: [
      'CraftSessionId=a',
      cookie,
      `knecht-share-${sessionId}=token`,
      `knecht-agent-${sessionId}=token`,
      `knecht-redirect=${encodeURIComponent('http://ide--7.preview.knecht.test/')}`,
      'knecht-theme=dark',
    ].join('; ') } })
    expect(seen.map(r => r.headers.cookie)).toEqual(['CraftSessionId=a; knecht-theme=dark'])
  })
})

describe('a request without a login', () => {
  // The cookie is valid for all of the domain: setting one would replace the login of the member behind an anonymous font request.
  it.each(['', 'ide', 'mailpit'])('gets no session cookie from the preview host "%s"', async (label) => {
    const res = await send({ host: host(label) })
    expect(res.status).toBe(401)
    expect(res.headers['set-cookie']).toBeUndefined()
  })
})

describe('a font of the dev server, which browsers request without cookies', () => {
  const FONT = '/src/fonts/Inter[wght].woff2'
  const devSession = (over: object = {}) => {
    sessionId = makeSession(makeProject(), { envState: 'up', tier: 'preview', previewHosts: ['site.ddev.site'], previewPort: 5173, ...over }).id
  }
  const font = (call: Call = {}) => send({ host: host(devServerLabel(sessionId)), path: FONT, ...call, headers: { origin: `http://${host()}`, ...call.headers } })
  beforeEach(() => {
    contentType = 'font/woff2'
    devSession()
  })

  it('loads without a login, but only the file itself', async () => {
    const res = await font({ path: `${FONT}?raw` })
    expect(res).toMatchObject({ status: 200, body: 'the tool', headers: { 'access-control-allow-origin': `http://${host()}` } })
    expect(seen.map(r => r.url)).toEqual([FONT])
  })

  it.each([
    ['another file', () => font({ path: '/src/app.js' })],
    ['a name that hides another file', () => font({ path: '/.env%3F.woff2' })],
    ['a write', () => font({ method: 'POST' })],
    ['a page of someone else', () => font({ headers: { origin: 'http://evil.example' } })],
    ['no page at all', () => font({ headers: { origin: undefined } })],
    ['the site itself', () => font({ host: host() })],
    ['the dev server of another session', () => font({ host: `${devServerLabel(sessionId + 1)}--${sessionId}.preview.knecht.test` })],
  ])('does not open %s', async (_, call) => {
    expect([401, 404]).toContain((await call()).status)
    expect(seen).toEqual([])
  })

  it.each([
    ['no dev server', { previewPort: null }],
    ['a stopped preview', { envState: 'stopped' }],
  ])('needs a login with %s', async (_, over) => {
    devSession(over)
    expect((await font()).status).toBe(401)
    expect(seen).toEqual([])
  })

  it('is not answered with something that is no font', async () => {
    contentType = 'text/html'
    const res = await font()
    expect(res.status).toBe(401)
    expect(res.body).not.toContain('the tool')
  })
})

describe('websocket upgrades', () => {
  const sockets = {
    ide: (): Call => ({ host: host('ide') }),
    terminal: (): Call => ({ path: '/api/sessions/999999/terminal' }),
  }

  it.each(Object.entries(sockets))('answer the %s instead of leaving it hanging when the login does not count', async (_name, socket) => {
    const { cookie } = await revokedLogin()
    for (const header of [undefined, 'nuxt-session=garbage', cookie]) {
      expect((await upgrade({ ...socket(), headers: { cookie: header } })).status).toBe(401)
    }
    const member = await signIn()
    expect((await upgrade({ ...socket(), headers: { cookie: member.cookie, origin: 'http://evil.example' } })).status).toBe(403)
  })

  it('let a member through', async () => {
    const { cookie } = await signIn()
    expect((await upgrade({ ...sockets.ide(), headers: { cookie } })).status).toBe(101)
    expect((await upgrade({ ...sockets.terminal(), headers: { cookie } })).status).toBe(404)
  })

  it('let a share guest and the browser of the agent into the dev server, but not into the IDE', async () => {
    const { token } = shareSession(sessionId, { shareLinkHours: null })
    const devServer = host(devServerLabel(sessionId))
    for (const cookie of [`knecht-share-${sessionId}=${token}`, `knecht-agent-${sessionId}=${previewAuthToken(sessionId)}`]) {
      expect((await upgrade({ host: devServer, headers: { cookie, origin: `http://${host()}` } })).status).toBe(101)
      expect((await upgrade({ host: host('ide'), headers: { cookie } })).status).toBe(401)
    }
    expect((await upgrade({ host: devServer })).status).toBe(401)
  })

  it('answer when the environment is not running', async () => {
    const { cookie } = await signIn()
    sessionId = makeSession(makeProject(), { envState: 'stopped', tier: 'preview' }).id
    expect((await upgrade({ ...sockets.ide(), headers: { cookie } })).status).toBe(409)
  })
})
