// Plays a flow in the dashboard, logged in, and records it: every frame Chrome draws, plus the
// times of the pointer moves, clicks, shortcuts, callouts and cuts. See ../SKILL.md for the flow format.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { ease, login, openDashboard, VIEWPORT } from './lib.mjs'

const { values: args } = parseArgs({ options: { url: { type: 'string' }, flow: { type: 'string' }, out: { type: 'string' } } })
if (!args.url || !args.flow || !args.out) {
  console.error('usage: take.mjs --url <app url> --flow <flow.mjs> --out <dir>')
  process.exit(2)
}

const out = resolve(args.out)
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'frames'), { recursive: true })

const { browser, context } = await openDashboard(args.url)
// Only a dev instance that is behind its release shows this notice.
await context.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
  document.head.insertAdjacentHTML('beforeend', '<style>a[href="/system"]:has([class*="arrow-up-circle"]){display:none!important}</style>')
}))
const page = await context.newPage()

const take = { duration: 0, frames: [], moves: [], clicks: [], keys: [], callouts: [], cuts: [], outro: null, error: null }
let started = 0
let cutting = false
const writes = []
const now = () => (Date.now() - started) / 1000

function keep(data, t) {
  if (!started || cutting || t < 0) return
  const file = `frames/${String(take.frames.length).padStart(6, '0')}.png`
  take.frames.push({ file, t })
  writes.push(writeFile(join(out, file), data))
}

// The screencast sends a frame whenever the page draws one, 60 a second while something moves.
// Single screenshots reach a fraction of that, and an animation recorded with them stutters.
const cdp = await context.newCDPSession(page)
cdp.on('Page.screencastFrame', (frame) => {
  cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {})
  keep(Buffer.from(frame.data, 'base64'), (frame.metadata.timestamp * 1000 - started) / 1000)
})

// A page that stands still sends no frame, so the film would start or go on with an old one.
async function still() {
  const shot = await page.screenshot({ type: 'png', caret: 'initial', animations: 'allow', timeout: 2000 }).catch(() => null)
  if (shot) keep(shot, now())
}

async function target(locator, position) {
  const scrolls = await locator.evaluate((el) => {
    const box = el.getBoundingClientRect()
    if (box.top >= 0 && box.bottom <= innerHeight) return false
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    return true
  })
  let box = await locator.boundingBox()
  for (let last = null; scrolls && box && (!last || Math.abs(last.y - box.y) > 0.5);) {
    last = box
    await sleep(120)
    box = await locator.boundingBox()
  }
  if (!box) throw new Error(`not on the page: ${locator}`)
  return { x: box.x + (position?.x ?? box.width / 2), y: box.y + (position?.y ?? box.height / 2) }
}

// The film draws its own pointer from these moves. The real one follows the same path, so the page
// reacts to it (hover, menus) at the moment the drawn one passes.
let pointer = { x: VIEWPORT.width * 0.55, y: VIEWPORT.height + 80 }
async function move(locator, position) {
  const from = pointer
  const to = await target(locator, position)
  const seconds = Math.min(1.3, Math.max(0.6, 0.45 + Math.hypot(to.x - from.x, to.y - from.y) * 0.0009))
  take.moves.push({ t: now(), seconds, ...to })
  pointer = to
  for (let begun = Date.now(), u = 0; u < 1; await sleep(8)) {
    u = Math.min(1, (Date.now() - begun) / (seconds * 1000))
    await page.mouse.move(from.x + (to.x - from.x) * ease(u), Math.min(VIEWPORT.height - 1, from.y + (to.y - from.y) * ease(u)))
  }
}

async function cut(work) {
  const from = now()
  // A film that begins with a cut begins after it, not with the page from before.
  if (from < 0.5) take.frames.length = 0
  cutting = true
  try {
    return await work()
  }
  finally {
    cutting = false
    take.cuts.push({ from, to: now() })
    await still()
  }
}

const KEYS = { ControlOrMeta: '\u2318', Meta: '\u2318', Control: 'Ctrl', Shift: '\u21E7', Alt: '\u2325', Enter: '\u21B5' }

const v = {
  // The caption of a beat, read while its actions play: a bold lead and a quieter rest. Null clears it.
  say(lead, rest = '') {
    take.callouts.push({ t: now(), lead, rest, title: false })
  },
  title(lead) {
    take.callouts.push({ t: now(), lead, rest: '', title: true })
  },
  // The card the film ends on.
  outro() {
    take.outro = {}
  },
  move,
  // `position` is a point inside the element, from its top left, for when the middle is the wrong place.
  // `trial` plays the click without doing it, for a take that stops before a part that costs a real run.
  async click(locator, { hold = 600, position, trial = false } = {}) {
    await move(locator, position)
    await sleep(250)
    take.clicks.push({ t: now() })
    await locator.click({ position, trial })
    await sleep(hold)
  },
  async type(locator, text, { hold = 400 } = {}) {
    await v.click(locator, { hold: 200 })
    await locator.pressSequentially(text, { delay: 70 })
    await sleep(hold)
  },
  // A shortcut nobody could see being pressed, so the film shows its keys.
  async press(combo, { hold = 600 } = {}) {
    take.keys.push({ t: now(), label: combo.split('+').map(key => KEYS[key] ?? key).join(' ') })
    await sleep(250)
    await page.keyboard.press(combo)
    await sleep(hold)
  },
  hold: ms => sleep(ms),
  // A wait the film leaves out.
  cut,
}

const api = async (path) => {
  const res = await page.request.get(path)
  if (!res.ok()) throw new Error(`GET ${path}: ${res.status()}`)
  return res.json()
}

try {
  await login(page)
  await page.goto('/')
  const { default: flow } = await import(pathToFileURL(resolve(args.flow)).href)
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  started = Date.now()
  await still()
  await flow({ page, api, v })
}
catch (e) {
  take.error = String(e?.stack ?? e).slice(0, 2000)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
}

take.duration = now()
started = 0
await cdp.send('Page.stopScreencast').catch(() => {})
await Promise.all(writes)
await context.close()
await browser.close()

take.frames.sort((a, b) => a.t - b.t)
writeFileSync(join(out, 'take.json'), JSON.stringify(take))
console.log(JSON.stringify({ out, seconds: Math.round(take.duration * 10) / 10, frames: take.frames.length, callouts: take.callouts.length, error: take.error }, null, 2))
process.exit(take.error ? 1 : 0)
