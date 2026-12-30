import { chromium } from 'playwright'
import { existsSync, readFileSync } from 'node:fs'

export const VIEWPORT = { width: 1440, height: 900 }
// How the pointer moves: slow off, fast between, slow on. The take and the film must agree on it.
export const ease = u => u ** 3 * (u * (6 * u - 15) + 10)

function testSecret() {
  const secret = process.env.KNECHT_TEST_AUTH ?? readDotenv('.env').KNECHT_TEST_AUTH
  if (!secret) {
    console.error('KNECHT_TEST_AUTH is neither set nor in ./.env')
    process.exit(2)
  }
  return secret
}

export async function openDashboard(url, viewport = VIEWPORT) {
  const baseURL = url.replace(/\/$/, '')
  // Production is served over HTTPS; without this the dev origin lacks secure-context APIs like the clipboard.
  const browser = await chromium.launch({ channel: 'chromium', args: [`--unsafely-treat-insecure-origin-as-secure=${new URL(baseURL).origin}`] })
  const context = await browser.newContext({
    baseURL,
    viewport,
    // The screencast records display pixels whatever the scale, so the film is laid out for one.
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  return { browser, context }
}

export async function login(page) {
  const res = await page.goto(`/_test/login?secret=${encodeURIComponent(testSecret())}`)
  if (!res?.ok()) throw new Error(`login failed: HTTP ${res?.status()} ${(await res?.text())?.slice(0, 200)}`)
}

function readDotenv(file) {
  if (!existsSync(file)) return {}
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n')
    .map(l => l.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, k, v]) => [k, v.replace(/^["']|["']$/g, '')]))
}
