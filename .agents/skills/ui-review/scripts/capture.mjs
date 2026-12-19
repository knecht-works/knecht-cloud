// Runs a flow against the dashboard, logged in, and writes screenshots, measurements and an
// optional video to --out. See ../SKILL.md for the flow format.
import { chromium } from 'playwright'
import AxeBuilder from '@axe-core/playwright'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
  options: {
    'url': { type: 'string' },
    'flow': { type: 'string' },
    'out': { type: 'string' },
    'video': { type: 'boolean', default: false },
    'api-delay': { type: 'string', default: '0' },
  },
})
if (!args.url || !args.flow || !args.out) {
  console.error('usage: capture.mjs --url <app url> --flow <flow.mjs> --out <dir> [--video] [--api-delay <ms>]')
  process.exit(2)
}

const baseURL = args.url.replace(/\/$/, '')
const out = resolve(args.out)
const viewport = { width: 1440, height: 900 }
const apiDelay = Number(args['api-delay'])
const secret = process.env.KNECHT_TEST_AUTH ?? readDotenv('.env').KNECHT_TEST_AUTH
if (!secret) {
  console.error('KNECHT_TEST_AUTH is neither set nor in ./.env')
  process.exit(2)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const report = { url: baseURL, viewport, apiDelay, shots: [], consoleErrors: [], pageErrors: [], video: null, error: null }
// Production is served over HTTPS; without this the dev origin lacks secure-context APIs like the clipboard.
const browser = await chromium.launch({ channel: 'chromium', args: [`--unsafely-treat-insecure-origin-as-secure=${new URL(baseURL).origin}`] })
const context = await browser.newContext({
  baseURL,
  viewport,
  colorScheme: 'dark',
  permissions: ['clipboard-read', 'clipboard-write'],
  recordVideo: args.video ? { dir: join(out, '.video'), size: viewport } : undefined,
})
// Layout shifts not caused by input, summed since the document loaded.
await context.addInitScript(() => {
  window.__cls = 0
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value
  }).observe({ type: 'layout-shift', buffered: true })
})

if (apiDelay > 0) {
  await context.route('**/api/**', async (route) => {
    await new Promise(r => setTimeout(r, apiDelay))
    await route.continue()
  })
}

const page = await context.newPage()
page.on('console', (m) => {
  if (m.type() === 'error') report.consoleErrors.push({ url: page.url(), text: m.text().slice(0, 500) })
})
page.on('pageerror', e => report.pageErrors.push({ url: page.url(), text: String(e).slice(0, 500) }))

async function shot(name, { fullPage = true } = {}) {
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {})
  await page.waitForTimeout(300)
  const file = `${name}.png`
  await page.screenshot({ path: join(out, file), fullPage })
  const cls = await page.evaluate(() => window.__cls ?? 0)
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  report.shots.push({
    name,
    file,
    path: new URL(page.url()).pathname,
    cls: Math.round(cls * 1000) / 1000,
    axe: axe.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.slice(0, 5).map(n => n.target.join(' ')) })),
  })
}

const api = async (path) => {
  const res = await page.request.get(path)
  if (!res.ok()) throw new Error(`GET ${path}: ${res.status()}`)
  return res.json()
}

try {
  const login = await page.goto(`/_test/login?secret=${encodeURIComponent(secret)}`)
  if (!login?.ok()) throw new Error(`login failed: HTTP ${login?.status()} ${(await login?.text())?.slice(0, 200)}`)
  const { default: flow } = await import(pathToFileURL(resolve(args.flow)).href)
  await flow({ page, shot, api })
}
catch (e) {
  report.error = String(e?.stack ?? e).slice(0, 2000)
  await page.screenshot({ path: join(out, 'error.png'), fullPage: true }).catch(() => {})
}

const video = page.video()
await context.close()
await browser.close()

if (video) {
  const webm = join(out, 'flow.webm')
  renameSync(await video.path(), webm)
  rmSync(join(out, '.video'), { recursive: true, force: true })
  report.video = { webm: 'flow.webm' }
  if (hasFfmpeg()) {
    ffmpeg('-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, 'flow.mp4'))
    ffmpeg('-i', webm, '-vf', 'fps=8,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse', join(out, 'flow.gif'))
    report.video = { webm: 'flow.webm', mp4: 'flow.mp4', gif: 'flow.gif' }
  }
}

writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify({ out, shots: report.shots.map(s => s.file), video: report.video, consoleErrors: report.consoleErrors.length, pageErrors: report.pageErrors.length, error: report.error }, null, 2))
process.exit(report.error ? 1 : 0)

function readDotenv(file) {
  if (!existsSync(file)) return {}
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n')
    .map(l => l.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, k, v]) => [k, v.replace(/^["']|["']$/g, '')]))
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  }
  catch {
    return false
  }
}

function ffmpeg(...a) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit' })
}
