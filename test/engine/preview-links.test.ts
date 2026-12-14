import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { db, schema } from '#server/db'
import { getSessionRow, makeProject, makeRun } from '../helpers/db'

const { brokenPreviewLinks, withoutLinks } = await import('#server/utils/preview-links')
const { PREVIEW_AUTH_HEADER } = await import('#server/utils/preview-fetch')

const pages = new Map<string, { status: number, type?: string, location?: string }>()
const fetched: { url: string, redirect?: RequestRedirect, auth: boolean }[] = []

function previewSession(overrides: Partial<typeof schema.sessions.$inferInsert> = {}) {
  const run = makeRun(makeProject(), [])
  db.update(schema.sessions)
    .set({ tier: 'preview', envState: 'up', previewHosts: ['site.ddev.site', 'de.site.ddev.site'], ...overrides })
    .where(eq(schema.sessions.id, run.sessionId))
    .run()
  return getSessionRow(run.sessionId)!
}

beforeEach(() => {
  process.env.KNECHT_BASE_URL = 'http://lvh.me:3333'
  pages.clear()
  fetched.length = 0
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    fetched.push({ url: url.href, redirect: init.redirect, auth: new Headers(init.headers).has(PREVIEW_AUTH_HEADER) })
    const page = pages.get(url.href) ?? { status: 404 }
    return new Response(page.status >= 300 && page.status < 400 ? null : '<html></html>', {
      status: page.status,
      headers: { 'content-type': page.type ?? 'text/html; charset=utf-8', ...page.location ? { location: page.location } : {} },
    })
  })
})
afterEach(() => {
  delete process.env.KNECHT_BASE_URL
  vi.unstubAllGlobals()
})

describe('brokenPreviewLinks', () => {
  it('accepts a working page of the session, on its primary and its labelled site, fetched without the hash', async () => {
    const s = previewSession()
    pages.set(`http://${s.id}.preview.lvh.me:3333/legal/imprint`, { status: 200 })
    pages.set(`http://de-site--${s.id}.preview.lvh.me:3333/impressum/`, { status: 200 })
    const text = `See [the imprint](http://${s.id}.preview.lvh.me:3333/legal/imprint#privacy) and http://de-site--${s.id}.preview.lvh.me:3333/impressum/.`

    expect(await brokenPreviewLinks(s, text)).toEqual([])
    expect(fetched).toEqual([
      { url: `http://${s.id}.preview.lvh.me:3333/legal/imprint`, redirect: 'manual', auth: true },
      { url: `http://de-site--${s.id}.preview.lvh.me:3333/impressum/`, redirect: 'manual', auth: true },
    ])
  })

  it('ignores links that lead elsewhere', async () => {
    const s = previewSession()
    expect(await brokenPreviewLinks(s, 'Docs: https://craftcms.com/docs and https://github.com/acme/app/pull/3')).toEqual([])
    expect(fetched).toEqual([])
  })

  it('refuses a missing page, a redirect without following it, a non-page and sandbox-only addresses', async () => {
    const s = previewSession()
    const base = `http://${s.id}.preview.lvh.me:3333`
    pages.set(`${base}/admin`, { status: 302, location: '/admin/login' })
    pages.set(`${base}/meta`, { status: 302, location: 'http://169.254.169.254/latest/meta-data' })
    pages.set(`${base}/odd`, { status: 301, location: 'http://[' })
    pages.set(`${base}/api/items`, { status: 200, type: 'application/json' })
    const text = [`${base}/nope`, `${base}/admin`, `${base}/meta`, `${base}/odd`, `${base}/api/items`, 'http://localhost/x', 'https://site.ddev.site/y'].join('\n')

    const broken = await brokenPreviewLinks(s, text)

    expect(broken.map(b => b.reason)).toEqual([
      'answers 404',
      `redirects to ${base}/admin/login`,
      'redirects to http://169.254.169.254/latest/meta-data',
      'redirects to http://[',
      'is not a page',
      expect.stringContaining('only works inside the sandbox'),
      expect.stringContaining('only works inside the sandbox'),
    ])
    expect(fetched.map(f => f.url)).toEqual([`${base}/nope`, `${base}/admin`, `${base}/meta`, `${base}/odd`, `${base}/api/items`])
  })

  it('refuses another session, an unknown site and a session without a preview', async () => {
    const s = previewSession()
    const code = previewSession({ tier: 'code' })
    const text = `http://${s.id + 1000}.preview.lvh.me:3333/ http://ide--${s.id}.preview.lvh.me:3333/`

    expect((await brokenPreviewLinks(s, text)).map(b => b.reason)).toEqual(['belongs to another session', 'is not a site of this preview'])
    expect((await brokenPreviewLinks(code, `http://${code.id}.preview.lvh.me:3333/`)).map(b => b.reason)).toEqual(['this session has no preview'])
  })

  it('keeps a link it cannot check without waking a stopped preview', async () => {
    const s = previewSession({ envState: 'stopped' })
    expect(await brokenPreviewLinks(s, `http://${s.id}.preview.lvh.me:3333/team`)).toEqual([])
    expect(fetched).toEqual([])
  })
})

describe('withoutLinks', () => {
  it('keeps the words of a markdown link and the path of a bare one', () => {
    const broken = [{ url: 'http://1.preview.x/a?b=1#c', reason: '' }, { url: 'http://1.preview.x/d', reason: '' }]
    expect(withoutLinks('Check [the page](http://1.preview.x/a?b=1#c) and http://1.preview.x/d now', broken))
      .toBe('Check the page and `/d` now')
  })

  it('leaves a longer URL alone when only its start is broken', () => {
    const broken = [{ url: 'http://localhost', reason: '' }, { url: 'http://1.preview.x/a', reason: '' }]
    expect(withoutLinks('Open http://localhost and [the team page](http://localhost/team). See http://1.preview.x/a/b and http://1.preview.x/a.', broken))
      .toBe('Open `/` and [the team page](http://localhost/team). See http://1.preview.x/a/b and `/a`.')
  })
})
