import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineEventHandler, setCookie, toNodeListener } from 'h3'
import { makeProject, makeSession } from '../helpers/db'
import { signIn } from '../helpers/login'

const upstream = vi.hoisted(() => ({ port: 0 }))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
vi.mock('#server/daemon/ide', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/ide')>(),
  get IDE_PORT() { return upstream.port },
}))
vi.mock('#server/daemon/session-sandbox', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/session-sandbox')>(),
  resolveSessionContainerIp: async () => '127.0.0.1',
}))

const { ideHostDir } = await import('#server/daemon/ide')
const preview = (await import('#server/middleware/preview')).default
const frameOptions = (await import('#server/middleware/frame-options')).default
const ideScripts = (await import('#server/middleware/ide-scripts')).default

const COMMIT = 'a'.repeat(40)
const BASE = `/stable-${COMMIT}/static`
const WORKBENCH = `${BASE}/out/vs/code/browser/workbench/workbench.js`
const LAYOUT = `${BASE}/out/vs/workbench/services/keybinding/browser/keyboardLayouts/layout.contribution.linux.js`
const NLS = `${BASE}/out/nls.messages.js`
const CSP = 'default-src \'self\'; script-src \'self\' \'unsafe-eval\' blob:; style-src \'self\' \'unsafe-inline\'; font-src \'self\' blob:;'
const page = (base = BASE) => `<!DOCTYPE html>
<html>
  <head>
    <link rel="stylesheet" href="${base}/out/vs/code/browser/workbench/workbench.css">
  </head>
  <script>globalThis._VSCODE_FILE_ROOT = '${base}/out/'</script>
  <script type="module" src="${base}/out/nls.messages.js"></script>
  <script type="module" src=""></script>
  <script type="module" src="${base}/out/vs/code/browser/workbench/workbench.js"></script>
</html>`

let served: { html: string, csp?: string }
let ide: Server
let knecht: Server
let ideHost: string
let login: string

const listen = async (handler: RequestListener): Promise<Server> => {
  const server = createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return server
}

function stage(path: string, content: string): void {
  const file = join(ideHostDir(), path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

beforeAll(async () => {
  login = (await signIn()).cookie
  const session = makeSession(makeProject(), { envState: 'up' })
  ideHost = `ide--${session.id}.preview.knecht.test:4000`
  ide = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', ...(served.csp ? { 'content-security-policy': served.csp } : {}) })
    res.end(served.html)
  })
  upstream.port = (ide.address() as AddressInfo).port
  knecht = await listen(toNodeListener(createApp()
    // As nuxt-auth-utils does on every request without a session.
    .use(defineEventHandler(event => setCookie(event, 'nuxt-session', 'empty')))
    .use(frameOptions)
    .use(ideScripts)
    .use(preview)))
})
afterAll(() => {
  ide.close()
  knecht.close()
})
beforeEach(() => {
  served = { html: page(), csp: CSP }
  rmSync(ideHostDir(), { recursive: true, force: true })
  stage('product.json', JSON.stringify({ commit: COMMIT }))
  stage('out/nls.messages.js', 'nls')
  stage('out/vs/code/browser/workbench/workbench.js', 'workbench')
  stage(LAYOUT.slice(BASE.length + 1), 'layout')
  stage('out/vs/code/browser/workbench/callback.html', '<script>1</script>')
  stage('out/media/icon.svg', '<svg/>')
  stage('secret.js', 'secret')
  stage('out/folder.js/index.html', '')
})

function get(host: string, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number, headers: IncomingHttpHeaders, body: string }> {
  return new Promise((resolve, reject) => {
    const { port } = knecht.address() as AddressInfo
    request({ host: '127.0.0.1', port, path, method, headers: { host, ...headers } }, (res) => {
      let body = ''
      res.on('data', c => body += c)
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    }).on('error', reject).end()
  })
}
const openIde = (cookie = '') => get(ideHost, '/', { accept: 'text/html', cookie: `${login}; ${cookie}` })
const scripts = (html: string) => [...html.matchAll(/<script type="module" (?:data-shared )?src="([^"]+)"/g)].map(m => m[1])

describe('the IDE page', () => {
  it('loads its big scripts from the dashboard and everything else from its own host', async () => {
    const { body, headers } = await openIde()
    expect(scripts(body)).toEqual([`//knecht.test:4000${NLS}`, `//knecht.test:4000${WORKBENCH}`])
    expect(body).toContain(`href="${BASE}/out/vs/code/browser/workbench/workbench.css"`)
    expect(body).toContain(`_VSCODE_FILE_ROOT = '${BASE}/out/'`)
    const csp = String(headers['content-security-policy'])
    expect(csp).toMatch(new RegExp(`script-src 'self' knecht\\.test:4000${BASE}/out/ 'sha256-[^']+' 'unsafe-eval' blob:;`))
    const [, fallback] = /<head><script>(.*?)<\/script>/.exec(body)!
    expect(csp).toContain(`'sha256-${createHash('sha256').update(fallback!).digest('base64')}'`)
    expect(csp.replace(/script-src[^;]*/, '')).toBe(CSP.replace(/script-src[^;]*/, ''))
  })

  it.each([
    ['another IDE version runs in the session', { html: page(`/stable-${'b'.repeat(40)}/static`), csp: CSP }],
    ['a script tag looks different', { html: page().replace(`src="${WORKBENCH}"`, `async src="${WORKBENCH}"`), csp: CSP }],
    ['a script tag is missing', { html: page().replace(NLS, ''), csp: CSP }],
    ['the policy has no known script rule', { html: page(), csp: 'default-src \'self\'' }],
    ['there is no policy', { html: page() }],
  ])('is served as it is when %s', async (_name, response) => {
    served = response
    const { body, headers } = await openIde()
    expect(body).toBe(response.html)
    expect(headers['content-security-policy']).toBe('csp' in response ? response.csp : undefined)
  })

  it('is served as it is while no complete IDE is staged', async () => {
    rmSync(join(ideHostDir(), 'product.json'))
    expect((await openIde()).body).toBe(page())
  })

  it('is served as it is to a browser that could not load the dashboard\'s scripts', async () => {
    const [, cookie] = /document\.cookie='([^;]+);/.exec((await openIde()).body)!
    const { body, headers } = await openIde(cookie)
    expect(body).toBe(page())
    expect(headers['content-security-policy']).toBe(CSP)
  })
})

describe('the scripts on the dashboard host', () => {
  it.each([[NLS, 'nls'], [WORKBENCH, 'workbench'], [LAYOUT, 'layout']])('serves %s to any origin without a cookie', async (path, body) => {
    const res = await get('knecht.test:4000', path)
    expect(res).toMatchObject({ status: 200, body })
    expect(res.headers).toMatchObject({
      'content-type': 'text/javascript; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=31536000, immutable',
      'access-control-allow-origin': '*',
      'content-length': String(body.length),
    })
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it.each([
    `/stable-${'b'.repeat(40)}/static/out/nls.messages.js`,
    `${BASE}/out/vs/code/browser/workbench/callback.html`,
    `${BASE}/out/media/icon.svg`,
    `${BASE}/product.json`,
    `${BASE}/out/../product.json`,
    `${BASE}/out/%2e%2e/product.json`,
    `${BASE}/out/..%2f..%2f..%2fknecht.db`,
    `${NLS}/`,
    `${BASE}/out/missing.js`,
    `${BASE}/node_modules/some/index.js`,
    `${BASE}/out/../secret.js`,
    `${BASE}/out/%2e%2e/secret.js`,
    `${BASE}/out/..%2fsecret.js`,
    `${BASE}/out/folder.js`,
  ])('refuses %s', async (path) => {
    expect((await get('knecht.test:4000', path)).status).toBe(404)
  })

  it('leaves the scripts of a session\'s host to its own IDE', async () => {
    expect((await get(ideHost, NLS, { cookie: login })).body).not.toBe('nls')
  })

  it('closes the file when the browser leaves during the download', async () => {
    stage('out/big.js', 'x'.repeat(20_000_000))
    const open = () => readdirSync('/proc/self/fd').filter((fd) => {
      try {
        return readlinkSync(`/proc/self/fd/${fd}`).endsWith('/out/big.js')
      }
      catch {
        return false
      }
    }).length
    const { port } = knecht.address() as AddressInfo
    const req = request({ host: '127.0.0.1', port, path: `${BASE}/out/big.js`, headers: { host: 'knecht.test:4000' } })
    await new Promise<void>((resolve) => {
      req.on('response', res => res.once('data', () => {
        res.pause()
        resolve()
      }))
      req.end()
    })
    expect(open()).toBe(1)
    req.destroy()
    await vi.waitFor(() => expect(open()).toBe(0))
  })

  it('only answers reads', async () => {
    expect((await get('knecht.test:4000', NLS, {}, 'POST')).status).toBe(404)
    expect(await get('knecht.test:4000', NLS, {}, 'HEAD')).toMatchObject({ status: 200, body: '' })
  })
})
