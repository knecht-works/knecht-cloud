// Turns a take into the film: the window on a calm ground, a drawn pointer, callouts and hard
// cuts over the waits that were left out. Also writes what the review needs. See ../SKILL.md.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { login, openDashboard, VIEWPORT } from './lib.mjs'

const { values: args } = parseArgs({ options: { url: { type: 'string' }, take: { type: 'string' }, out: { type: 'string' } } })
if (!args.url || !args.take || !args.out) {
  console.error('usage: render.mjs --url <app url> --take <take dir> --out <dir>')
  process.exit(2)
}

const takeDir = resolve(args.take)
const out = resolve(args.out)
const work = join(out, '.work')
const take = JSON.parse(readFileSync(join(takeDir, 'take.json'), 'utf8'))
if (take.error) {
  console.error(`the take failed, record it again: ${take.error}`)
  process.exit(2)
}

const FPS = 60
const FRAME = { width: 1920, height: 1080 }
// The window is as large as the recording, so no pixel of it is scaled.
const WINDOW = { x: (FRAME.width - VIEWPORT.width) / 2, y: 36, ...VIEWPORT }
const BAND_Y = (WINDOW.y + WINDOW.height + FRAME.height) / 2
const FADE = 0.3
const KEYS_SHOWN = 1.6
const POINTER = { size: 44, pad: 24 }
POINTER.tip = { x: POINTER.pad + POINTER.size * 5 / 24, y: POINTER.pad + POINTER.size * 3 / 24 }
// A click presses the pointer down in steps and lets it up again: scale, then when (seconds after the click).
const PRESS = [[0.94, [0, 0.03], [0.2, 0.24]], [0.88, [0.03, 0.06], [0.16, 0.2]], [0.84, [0.06, 0.16]]]
const OUTRO = 3

rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'review'), { recursive: true })
mkdirSync(work, { recursive: true })

// Film time: the take without the waits that were cut.
const cuts = [...take.cuts].sort((a, b) => a.from - b.from)
function at(t) {
  let saved = 0
  for (const c of cuts) {
    if (t <= c.from) break
    saved += Math.min(t, c.to) - c.from
  }
  return t - saved
}
const played = at(take.duration)
const total = played + (take.outro ? OUTRO : 0)
const n = x => Number(x.toFixed(4))

const frames = []
for (const frame of take.frames) {
  if (cuts.some(c => frame.t > c.from && frame.t < c.to)) continue
  const t = frames.length ? at(frame.t) : 0
  if (frames.length && t - frames.at(-1).t < 0.5 / FPS) continue
  frames.push({ file: join(takeDir, frame.file), t })
}
if (!frames.length) {
  console.error('the take has no frames')
  process.exit(2)
}
const concat = ['ffconcat version 1.0']
frames.forEach((frame, i) => concat.push(`file '${frame.file}'`, `duration ${n((frames[i + 1]?.t ?? played) - frame.t)}`))
concat.push(`file '${frames.at(-1).file}'`)
writeFileSync(join(work, 'frames.txt'), concat.join('\n'))

let beat = 0
const callouts = take.callouts
  .map((c, i) => ({ ...c, from: at(c.t), to: at(take.callouts[i + 1]?.t ?? take.duration) }))
  .filter(c => c.lead && c.to - c.from > 0.05)
  .map(c => ({ ...c, text: `${c.lead} ${c.rest}`.trim(), number: c.title ? null : ++beat }))
const keys = (take.keys ?? []).map(k => ({ ...k, from: at(k.t), to: at(k.t) + KEYS_SHOWN }))

// Drawn inside the dashboard, so the film uses its fonts and tokens.
const { browser, context } = await openDashboard(args.url, FRAME)
const page = await context.newPage()
await login(page)
await page.goto('/')
await page.addStyleTag({ content: `
  html, body { background: transparent !important; }
  body > * { display: none !important; }
  #stage { display: block !important; position: fixed; inset: 0; font-family: var(--font-sans); color: var(--ui-text-highlighted); }
  #stage .line { position: absolute; left: 0; right: 0; top: ${BAND_Y}px; transform: translateY(-50%); display: flex; justify-content: center; align-items: center; gap: 14px; font-size: 38px; font-weight: 650; letter-spacing: -0.02em; white-space: nowrap; }
  #stage .line.title { font-size: 44px; }
  #stage .line .number { display: grid; place-items: center; width: 46px; height: 46px; border-radius: 12px; background: var(--ui-bg-accented); box-shadow: inset 0 0 0 1px var(--ui-border-accented); font: 600 23px var(--font-mono); }
  #stage .line .rest { color: var(--ui-text-muted); font-weight: 500; }
  #stage .ground { position: absolute; inset: 0; background: var(--ui-bg-base); }
  #stage .outro { position: absolute; inset: 0; display: grid; place-content: center; }
  #stage .outro img { height: 120px; }
  #stage .keys { position: absolute; left: 50%; top: ${WINDOW.y + WINDOW.height - 120}px; transform: translateX(-50%); padding: 12px 26px; border-radius: 16px; background: var(--ui-bg-elevated); box-shadow: inset 0 0 0 1px var(--ui-border-accented), 0 16px 40px rgba(0,0,0,.6); font: 600 34px var(--font-sans); letter-spacing: 0.04em; }
` })
await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="stage"></div>'))
await page.evaluate(() => document.fonts.ready)
const stage = page.locator('#stage')
const box = `position:absolute;left:${WINDOW.x}px;top:${WINDOW.y}px;width:${WINDOW.width}px;height:${WINDOW.height}px;border-radius:14px`
async function draw(name, html, options = { omitBackground: true }) {
  await stage.evaluate(async (el, html) => {
    el.innerHTML = html
    // A picture that has not arrived yet would be missing from the film.
    await Promise.all([...el.querySelectorAll('img')].map(img => img.decode()))
  }, html)
  await page.screenshot({ path: join(work, name), ...options })
  return join(work, name)
}
const escape = text => text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])

// The ground of every dashboard screen: black with the faint grid.
const field = '<div class="ground"></div><div class="k-bg-grid"></div>'
const ground = await draw('ground.png', `${field}<div style="${box};outline:1px solid var(--ui-border);box-shadow:0 30px 80px rgba(0,0,0,.6)"></div>`, {})
const mask = await draw('mask.png', `<div style="position:absolute;inset:0;background:#000"></div><div style="${box};background:#fff"></div>`, { clip: WINDOW })
for (const [i, k] of keys.entries()) k.file = await draw(`keys-${i}.png`, `<div class="keys">${escape(k.label)}</div>`)
for (const [i, c] of callouts.entries()) c.file = await draw(`callout-${i}.png`, `<div class="line${c.title ? ' title' : ''}">${c.number ? `<span class="number">${c.number}</span>` : ''}<span>${escape(c.lead)}</span>${c.rest ? `<span class="rest">${escape(c.rest)}</span>` : ''}</div>`)
const arrow = scale => `<div style="position:absolute;left:0;top:0;padding:${POINTER.pad}px;filter:drop-shadow(0 6px 10px rgba(0,0,0,.5))"><svg viewBox="0 0 24 24" width="${POINTER.size}" height="${POINTER.size}" style="display:block;transform-origin:21% 13%;transform:scale(${scale})"><path d="M5 3v17.2l4.7-4.3 3.2 7.1 3-1.3-3.1-7h6.4z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg></div>`
const pointerClip = { clip: { x: 0, y: 0, width: POINTER.size + POINTER.pad * 2, height: POINTER.size + POINTER.pad * 2 }, omitBackground: true }
const pointers = []
for (const scale of [1, ...PRESS.map(([scale]) => scale)]) pointers.push(await draw(`pointer-${pointers.length}.png`, arrow(scale), pointerClip))
const outro = take.outro && {
  from: played - FADE,
  to: total + 1,
  file: await draw('outro.png', `${field}<div class="outro"><img src="/mascot/knecht-logo-dark.svg"></div>`, {}),
}
await browser.close()

// A value that moves from step to step, written as one ffmpeg expression over the time `T`.
function track(start, steps, ease) {
  let last = start
  let expr = `${n(start)}`
  for (const step of steps) {
    if (step.value !== last) expr += `+${n(step.value - last)}*${ease(`clip((${'T'}-${n(step.t)})/${n(step.seconds)},0,1)`)}`
    last = step.value
  }
  return expr
}
// lib.mjs has the same curve for the real pointer.
const ease = u => `(pow(${u},3)*(${u}*(6*${u}-15)+10))`

const moves = take.moves.map(m => ({ ...m, t: at(m.t) }))
const startX = VIEWPORT.width * 0.55
const startY = VIEWPORT.height + 80
const pointerX = `${track(startX, moves.map(m => ({ ...m, value: m.x })), ease)}-${n(POINTER.tip.x)}`.replaceAll('T', 't')
const pointerY = `${track(startY, moves.map(m => ({ ...m, value: m.y })), ease)}-${n(POINTER.tip.y)}`.replaceAll('T', 't')
const clicks = take.clicks.map(c => at(c.t))
const pressed = PRESS.map(([, ...spans]) => clicks.flatMap(c => spans.map(([from, to]) => `gte(t,${n(c + from)})*lt(t,${n(c + to)})`)).join('+') || '0')
const shown = [`not(${pressed.join('+')})`, ...pressed]

const still = file => ['-loop', '1', '-framerate', String(FPS), '-t', String(n(total)), '-i', file]
const overlays = [...callouts, ...keys, ...(outro ? [outro] : [])]
const first = 1 + pointers.length + 2
const graph = [
  `[0:v]fps=${FPS}[p0]`,
  ...pointers.map((_, i) => `[p${i}][${i + 1}:v]overlay=x='${pointerX}':y='${pointerY}':format=rgb:enable='${shown[i]}'[p${i + 1}]`),
  `[p${pointers.length}]format=rgba[shot]`,
  `[${first - 1}:v]format=gray[mask]`,
  `[shot][mask]alphamerge[window]`,
  `[${first - 2}:v][window]overlay=${WINDOW.x}:${WINDOW.y}:format=rgb[v0]`,
  ...overlays.map((o, i) => `[${i + first}:v]format=rgba,fade=t=in:st=${n(o.from)}:d=${FADE}:alpha=1,fade=t=out:st=${n(o.to - FADE)}:d=${FADE}:alpha=1[o${i}];[v${i}][o${i}]overlay=0:0:format=rgb:enable='between(t,${n(o.from)},${n(o.to)})'[v${i + 1}]`),
  // Everything above stays RGB (an overlay turns to YUV on its own, and washes the colours out a
  // little each time). Tagged as sRGB with the HD matrix: untagged, macOS plays it brighter and flatter.
  `[v${overlays.length}]scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1:range=tv[film]`,
]
writeFileSync(join(work, 'graph.txt'), graph.join(';\n'))

const film = join(out, 'film.mp4')
ffmpeg(
  '-f', 'concat', '-safe', '0', '-i', join(work, 'frames.txt'),
  ...pointers.flatMap(still), ...still(ground), ...still(mask),
  ...overlays.flatMap(o => still(o.file)),
  '-/filter_complex', join(work, 'graph.txt'), '-map', '[film]',
  '-t', String(n(total)), '-r', String(FPS), '-c:v', 'libx264', '-preset', 'slow', '-crf', '15',
  '-movflags', '+faststart', film,
)

if (outro) ffmpeg('-ss', String(n(total - 1)), '-i', film, '-frames:v', '1', join(out, 'outro.png'))
ffmpeg('-i', film, '-vf', `fps=${n(16 / total)},scale=640:-1,tile=4x4`, '-frames:v', '1', join(out, 'review', 'contact.jpg'))
callouts.forEach((c, i) => ffmpeg('-ss', String(n(Math.min(c.from + 1, (c.from + c.to) / 2))), '-i', film, '-frames:v', '1', join(out, 'review', `callout-${String(i + 1).padStart(2, '0')}.jpg`)))
rmSync(work, { recursive: true, force: true })

const words = text => text.trim().split(/\s+/).length
const warnings = [
  ...(total > 60 ? [`the film runs ${Math.round(total)} s, over the 60 s a launch clip gets`] : []),
  ...(take.outro ? [] : ['no outro: end the flow with v.outro()']),
  ...callouts.filter(c => words(c.text) > Math.max(9, (c.to - c.from) * 2.5)).map(c => `too long to read in ${n(c.to - c.from)} s: "${c.text}"`),
  ...callouts.filter(c => c.to - c.from < 1.5).map(c => `on screen for under 1.5 s: "${c.text}"`),
]
console.log(JSON.stringify({
  film,
  seconds: Math.round(total * 10) / 10,
  callouts: callouts.map(c => ({ at: Math.round(c.from * 10) / 10, until: Math.round(c.to * 10) / 10, text: c.text })),
  cuts: cuts.map(c => ({ at: Math.round(at(c.from) * 10) / 10, left_out: Math.round((c.to - c.from) * 10) / 10 })),
  review: join(out, 'review'),
  warnings,
}, null, 2))

function ffmpeg(...a) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit' })
}
