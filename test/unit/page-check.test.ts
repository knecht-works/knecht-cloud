import { expect, it } from 'vitest'
import { pageProblem, type PageFacts } from '#server/daemon/page-check'

const PAGE = 'http://7.preview.knecht.test/'
const facts = (over: Partial<PageFacts> = {}): PageFacts => ({
  status: 200, url: PAGE, title: 'Shop', images: { total: 0, broken: 0 }, assets: [], scriptErrors: [], links: [], ...over,
})
const missing = (url: string) => facts({ assets: [{ url, reason: 'HTTP 404' }] })

it('accepts a page that loads with everything it needs', () => {
  expect(pageProblem(facts())).toBeNull()
  expect(pageProblem(facts({ links: [{ url: `${PAGE}blog`, status: 404 }, { url: `${PAGE}news`, status: null }] }))).toBeNull()
})

it('leaves to the judgement what does not prove a broken site', () => {
  expect(pageProblem(facts({ status: 404 }))).toBeNull()
  expect(pageProblem(facts({ scriptErrors: ['Error: `apiKey` is missing.'], images: { total: 3, broken: 1 } }))).toBeNull()
  expect(pageProblem(missing('https://cdn.example.com/widget.js'))).toBeNull()
})

it.each(['/build/app.css', 'http://0.0.0.0:8000/app.js', 'http://localhost:5173/@vite/client', 'https://shop.ddev.site:5173/main.js', 'http://dev-0123--7.preview.knecht.test/@vite/client', 'http://assets--7.preview.knecht.test/app.css'])('refuses a page whose own style or script does not load: %s', (asset) => {
  const url = new URL(asset, PAGE).href
  expect(pageProblem(missing(url))).toContain(url)
})

it('refuses a server error, on the start page and behind its links', () => {
  expect(pageProblem(facts({ status: 503 }))).toContain('HTTP 503')
  expect(pageProblem(facts({ links: [{ url: `${PAGE}blog`, status: 500 }] }))).toContain('/blog (HTTP 500)')
})
