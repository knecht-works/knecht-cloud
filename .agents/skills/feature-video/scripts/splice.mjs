// Joins the start of one take to the rest of another: a film whose long part costs a real run gets a
// new beginning without that run. The page must look the same where the two meet.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { head: { type: 'string' }, tail: { type: 'string' }, from: { type: 'string' }, out: { type: 'string' } } })
if (!args.head || !args.tail || !args.from || !args.out) {
  console.error('usage: splice.mjs --head <take dir> --tail <take dir> --from <second of the tail it joins at> --out <take dir>')
  process.exit(2)
}

const read = dir => JSON.parse(readFileSync(join(dir, 'take.json'), 'utf8'))
const head = read(args.head)
const tail = read(args.tail)
const from = Number(args.from)
const shift = head.duration - from
const out = resolve(args.out)
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'frames'), { recursive: true })

const frames = []
const add = (dir, frame, t) => {
  const file = `frames/${String(frames.length).padStart(6, '0')}.png`
  cpSync(join(dir, frame.file), join(out, file))
  frames.push({ file, t })
}
for (const frame of head.frames) add(args.head, frame, frame.t)
for (const frame of tail.frames) if (frame.t >= from) add(args.tail, frame, frame.t + shift)

const rest = list => (list ?? []).filter(e => e.t >= from).map(e => ({ ...e, t: e.t + shift }))
const take = {
  duration: tail.duration + shift,
  frames,
  moves: [...head.moves, ...rest(tail.moves)],
  clicks: [...head.clicks, ...rest(tail.clicks)],
  keys: [...head.keys, ...rest(tail.keys)],
  callouts: [...head.callouts, ...rest(tail.callouts)],
  cuts: [...head.cuts, ...tail.cuts.filter(c => c.from >= from).map(c => ({ from: c.from + shift, to: c.to + shift }))],
  outro: tail.outro,
  error: head.error ?? tail.error,
}
writeFileSync(join(out, 'take.json'), JSON.stringify(take))
console.log(JSON.stringify({ out, seconds: Math.round(take.duration * 10) / 10, frames: frames.length, joined_at: Math.round(head.duration * 100) / 100 }, null, 2))
