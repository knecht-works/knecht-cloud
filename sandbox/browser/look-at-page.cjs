// Runs in the web container: opens a page of the preview in the agent's Chromium and prints what it measured as JSON.
const { writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')

const { url, screenshot, html, launchOptions, contextOptions } = JSON.parse(process.env.KNECHT_LOOK)
const { chromium } = createRequire(process.env.PLAYWRIGHT_CLI)('playwright-core')

const LOAD_MS = 60_000
const SETTLE_MS = 5_000
const LINKS = 3
const CONTAINER_ONLY = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|.+\.ddev\.site)$/
const CONTAINER_ONLY_SHOWN = 3
const NO_PAGE = /\.(?!html?$|php$)[a-z0-9]{2,5}$|log-?out|sign-?out|abmelden|delete|remove/i

// Links into different parts of the site: those pages use different templates.
function sample(hrefs, current) {
  const bySection = new Map()
  for (const href of hrefs) {
    const link = URL.parse(href)
    if (!link || link.host !== current.host || link.pathname === current.pathname || NO_PAGE.test(link.pathname)) continue
    const section = link.pathname.split('/')[1]
    if (!bySection.has(section)) bySection.set(section, `${link.origin}${link.pathname}`)
  }
  return [...bySection.values()].slice(0, LINKS)
}

async function open(page, address, waitUntil) {
  let answer = null
  page.on('response', (response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) answer = response
  })
  await page.goto(address, { waitUntil, timeout: LOAD_MS }).catch((error) => {
    // Chromium reports an answer without a body as a failed navigation.
    if (!error.message.includes('ERR_HTTP_RESPONSE_CODE_FAILURE')) throw error
  })
  return answer
}

async function look(context) {
  const page = await context.newPage()
  const assets = []
  const scriptErrors = []
  const containerOnly = new Set()
  const isAsset = request => ['stylesheet', 'script'].includes(request.resourceType())
  page.on('request', (request) => {
    if (CONTAINER_ONLY.test(URL.parse(request.url())?.hostname ?? '')) containerOnly.add(request.url())
  })
  page.on('response', (response) => {
    if (response.status() >= 400 && isAsset(response.request())) assets.push({ url: response.url(), reason: `HTTP ${response.status()}` })
  })
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'failed'
    if (isAsset(request) && reason !== 'net::ERR_ABORTED') assets.push({ url: request.url(), reason })
  })
  page.on('pageerror', error => scriptErrors.push(String(error).slice(0, 200)))
  const answer = await open(page, url, 'load')
  await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => {})
  await page.screenshot({ path: screenshot })
  writeFileSync(html, await page.content())
  const seen = await page.evaluate(() => {
    const images = [...document.images].filter(image => image.currentSrc && image.complete)
    return {
      title: document.title,
      images: { total: images.length, broken: images.filter(image => !image.naturalWidth).length },
      hrefs: [...document.querySelectorAll('a[href]')].map(a => a.href),
    }
  })
  const { hrefs, ...facts } = seen
  const links = await Promise.all(sample(hrefs, new URL(answer?.url() ?? url)).map(async (link) => {
    const tab = await context.newPage()
    const status = await open(tab, link, 'commit').then(r => r?.status() ?? null, () => null)
    return { url: link, status }
  }))
  return { status: answer?.status() ?? null, url: answer?.url() ?? url, ...facts, assets, scriptErrors: [...new Set(scriptErrors)].slice(0, 5), containerOnly: [...containerOnly].slice(0, CONTAINER_ONLY_SHOWN), links }
}

async function main() {
  const browser = await chromium.launch(launchOptions)
  try {
    const context = await browser.newContext(contextOptions)
    const facts = await look(context).catch(error => ({ error: String(error.message).split('\n')[0] }))
    process.stdout.write(JSON.stringify(facts))
  }
  finally {
    await browser.close()
  }
}

void main()
