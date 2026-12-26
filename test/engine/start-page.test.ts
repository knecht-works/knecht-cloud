import type { IncomingMessage, ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { withServer } from '../helpers/http-server'
import { makeProject, makeSession } from '../helpers/db'

const site = vi.hoisted(() => ({ port: 0 }))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/ddev', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/ddev')>(),
  previewTargetPort: () => site.port,
}))
const { requireStartPage } = await import('#server/daemon/start-page')

const generated = { ddevEnv: { webserver: null, phpVersion: null, dbType: null, dbVersion: null, nodeVersion: null, packageManager: null, detected: { source: 'generated' as const, fields: {}, warnings: [] } } }

async function check(answer: (req: IncomingMessage, res: ServerResponse) => void, limits = { startingMs: 0, errorMs: 0 }) {
  const session = makeSession(makeProject(), { envState: 'up', tier: 'preview', previewHosts: ['shop.ddev.site'], urlMode: 'env' })
  await withServer({ 'GET /': answer, 'GET /de/': (_req, res) => res.end('ok'), 'GET /broken': (_req, res) => res.writeHead(500).end() }, async (origin) => {
    site.port = Number(new URL(origin).port)
    await requireStartPage(session.id, undefined, limits)
  })
}

it('accepts any page that is no server error', async () => {
  await check((_req, res) => res.end('ok'))
  await check((_req, res) => res.writeHead(404).end())
  await check((_req, res) => res.writeHead(302, { location: '/de/' }).end())
  await check((_req, res) => res.writeHead(301, { location: 'https://elsewhere.example.com/' }).end())
})

it('refuses a server error, also behind a redirect', async () => {
  await expect(check((_req, res) => res.writeHead(500).end())).rejects.toThrow('HTTP 500')
  await expect(check((_req, res) => res.writeHead(302, { location: '/broken' }).end())).rejects.toThrow('HTTP 500')
})

it('waits for a dev server that answers 503 while it starts', async () => {
  let asked = 0
  await check((_req, res) => res.writeHead(++asked > 1 ? 200 : 503).end(), { startingMs: 5000, errorMs: 0 })
  expect(asked).toBe(2)
})

it('does not wait for a 503 the application gives itself', async () => {
  const uninstalled = check((_req, res) => res.writeHead(503, { 'x-powered-by': 'Craft CMS' }).end(), { startingMs: 60_000, errorMs: 0 })
  await expect(uninstalled).rejects.toThrow('HTTP 503')
})

it('refuses a project that serves nothing', async () => {
  const session = makeSession(makeProject(generated), { envState: 'up', tier: 'preview' })
  await expect(requireStartPage(session.id)).rejects.toThrow('needs a dev server')
})
