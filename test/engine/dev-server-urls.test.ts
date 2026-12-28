import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, toNodeListener } from 'h3'
import { makeProject, makeSession } from '../helpers/db'

const upstream = vi.hoisted(() => ({ port: 0, html: '' }))
vi.mock('#server/daemon/envs', () => import('../helpers/fakes/envs').then(m => m.module))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/ddev', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/ddev')>(),
  previewTargetPort: () => upstream.port,
  readDdevHosts: () => ({ primary: 'rotax.ddev.site', all: ['rotax.ddev.site', 'cp.rotax.ddev.site'] }),
}))

const { proxyRunPreview } = await import('#server/utils/preview-proxy')
const { devServerLabel } = await import('#server/utils/dev-origin')
const { devServerNote } = await import('#server/daemon/dev-server')

let site: Server
beforeAll(async () => {
  site = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(upstream.html)
  })
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  upstream.port = (site.address() as AddressInfo).port
})
afterAll(() => site.close())

async function page(sessionId: number, html: string): Promise<string> {
  upstream.html = html
  const app = createApp().use(event => proxyRunPreview(event, sessionId, { internal: false }))
  const server = createServer(toNodeListener(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address() as AddressInfo
    return await new Promise<string>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '/', headers: { host: `${sessionId}.preview.knecht.test`, accept: 'text/html' } }, (res) => {
        let body = ''
        res.on('data', c => body += c)
        res.on('end', () => resolve(body))
      }).on('error', reject).end()
    })
  }
  finally {
    server.close()
  }
}

function devSession(urlMode: 'env' | 'rewrite', previewPort: number | null = 3000) {
  const project = makeProject({ previewAccess: 'public' })
  return makeSession(project, { envState: 'up', tier: 'preview', previewHosts: ['rotax.ddev.site'], previewPort, urlMode })
}

describe('preview proxy and the local dev server URL', () => {
  for (const urlMode of ['env', 'rewrite'] as const) {
    it(`points a local dev server script at the dev origin in ${urlMode} mode`, async () => {
      const session = devSession(urlMode)
      const dev = `${devServerLabel(session.id)}--${session.id}.preview.knecht.test`
      const body = await page(session.id, [
        '<html><head>',
        '<script type="module" src="https://localhost:3000/assets/js/app.ts"></script>',
        '<script type="module" src="https://rotax.ddev.site:3000/@vite/client"></script>',
        '</head></html>',
      ].join(''))
      expect(body).toContain(`<script crossorigin="use-credentials" type="module" src="http://${dev}/assets/js/app.ts"></script>`)
      expect(body).toContain(`<script crossorigin="use-credentials" type="module" src="http://${dev}/@vite/client"></script>`)
    })

    it(`points the session's own preview address on the dev port at the dev origin in ${urlMode} mode`, async () => {
      const session = devSession(urlMode)
      const dev = `${devServerLabel(session.id)}--${session.id}.preview.knecht.test`
      const own = `${session.id}.preview.knecht.test`
      const other = `<script type="module" src="http://${session.id + 1}.preview.knecht.test:3000/app.ts"></script>`
      const built = `<script type="module" src="http://${own}/dist/app.js"></script>`
      const body = await page(session.id, [
        '<html><head>',
        `<script type="module" src="http://${own}:3000/@vite/client"></script>`,
        `<script type="module" src="http://cp-rotax--${own}:3000/src/cp.ts"></script>`,
        other,
        built,
        '</head></html>',
      ].join(''))
      expect(body).toContain(`<script crossorigin="use-credentials" type="module" src="http://${dev}/@vite/client"></script>`)
      expect(body).toContain(`<script crossorigin="use-credentials" type="module" src="http://${dev}/src/cp.ts"></script>`)
      expect(body).toContain(other)
      expect(body).toContain(built)
    })
  }
})

describe('devServerNote', () => {
  async function note(html: string | ((sessionId: number) => string), previewHosts = ['rotax.ddev.site']): Promise<string | null> {
    const session = makeSession(makeProject(), { envState: 'up', tier: 'preview', previewHosts, previewPort: 3000 })
    upstream.html = typeof html === 'string' ? html : html(session.id)
    return devServerNote(session.id)
  }

  it('says that the start page loads nothing from the dev server', async () => {
    expect(await note('<script type="module" src="/dist/app-abc.js"></script>')).toContain('loads nothing from it')
  })

  it('has nothing to say about an address of a developer\'s machine, since previews lead it to the dev server', async () => {
    expect(await note('<script type="module" src="https://localhost:3000/assets/js/app.ts"></script>')).toBeNull()
  })

  it('has nothing to say about the preview\'s own address on the dev port, but does about another session\'s', async () => {
    const script = (id: number) => `<script type="module" src="http://${id}.preview.knecht.test:3000/src/app.ts"></script>`
    expect(await note(script)).toBeNull()
    expect(await note(id => script(id + 1))).toContain('loads nothing from it')
  })
})
