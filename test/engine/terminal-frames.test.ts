import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import wsAdapter from 'crossws/adapters/node'
import { createApp, createRouter, toNodeListener } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeProject, makeRun, makeSession } from '../helpers/db'
import { signIn } from '../helpers/login'

const LINES = 200_000
const LINE = 'a line of output that waits in the container'
const OUTPUT_BYTES = Buffer.byteLength(`${LINE}\n`) * LINES

const resizes: unknown[][] = []

// The container: a real shell, and a note of every size it was given.
vi.mock('#server/daemon/terminal', () => ({
  openRunTerminal: async () => {
    const shell = spawn('sh', { stdio: ['pipe', 'pipe', 'ignore'] })
    const stream = Duplex.from({ readable: shell.stdout, writable: shell.stdin } as never)
    return { stream, resize: (...size: unknown[]) => void resizes.push(size), close: async () => void shell.kill('SIGKILL') }
  },
}))

const terminalRoute = (await import('#server/api/sessions/[id]/terminal')).default

let server: Server
let sessionId: number
const sockets: WebSocket[] = []

beforeEach(async () => {
  resizes.length = 0
  const project = makeProject()
  const session = makeSession(project, { envState: 'up' })
  makeRun(project, [], { sessionId: session.id })
  sessionId = session.id
  const app = createApp().use(createRouter().get('/api/sessions/:id/terminal', terminalRoute))
  server = createServer(toNodeListener(app))
  server.on('upgrade', wsAdapter(app.websocket as never).handleUpgrade)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
})
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close()
  server.close()
})

async function openTab(query = '') {
  const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/sessions/${sessionId}/terminal?service=web${query}`, { headers: { cookie: (await signIn()).cookie } } as unknown as string[])
  sockets.push(socket)
  socket.binaryType = 'arraybuffer'
  const tab = {
    output: '',
    received: 0,
    onOutput: (_bytes: number) => {},
    open: true,
    send: (frame: unknown) => socket.send(typeof frame === 'string' ? frame : JSON.stringify(frame)),
    // The shell answers in order, so this output proves every frame before it was handled.
    handled: async () => {
      tab.send({ t: 'i', d: 'echo handled\n' })
      await vi.waitFor(() => expect(tab.output).toMatch(/handled\n$/))
      return tab.output.slice(0, -'handled\n'.length)
    },
  }
  socket.onmessage = (e) => {
    const data = Buffer.from(e.data as ArrayBuffer)
    tab.output += data.toString()
    tab.received += data.length
    tab.onOutput(data.length)
  }
  socket.onclose = () => {
    tab.open = false
  }
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve()
    socket.onerror = () => reject(new Error('The terminal did not open'))
  })
  return tab
}

async function settled(tab: { received: number }): Promise<number> {
  let before
  do {
    before = tab.received
    await sleep(300)
  } while (!before || tab.received !== before)
  return before
}

describe('a frame from the terminal tab', () => {
  it('types into the shell, with fields the server does not know', async () => {
    const tab = await openTab()
    tab.send({ t: 'i', d: 'echo one\n' })
    tab.send({ t: 'i', d: 'echo two\n', seq: 2, cols: 'wide', n: null, meta: { tab: 'a' } })
    tab.send({ t: 'i', d: '' })

    expect(await tab.handled()).toBe('one\ntwo\n')
    expect(resizes).toEqual([])
  })

  it('resizes the shell, with fields the server does not know', async () => {
    const tab = await openTab()
    tab.send({ t: 'r', cols: 120, rows: 40 })
    tab.send({ t: 'r', cols: 80.5, rows: 24, d: 7, pixel: { w: 900, h: 600 } })

    expect(await tab.handled()).toBe('')
    expect(resizes).toEqual([[120, 40], [80.5, 24]])
  })

  it('does not resize to nothing', async () => {
    const tab = await openTab()
    for (const frame of [{ t: 'r', cols: 0, rows: 40 }, { t: 'r', cols: 120, rows: 0 }, { t: 'r', cols: 120 }, { t: 'r', rows: 40 }, { t: 'r' }, { t: 'r', cols: null, rows: null }]) tab.send(frame)

    expect(await tab.handled()).toBe('')
    expect(resizes).toEqual([])
  })

  it('does not resize to a size sent as text', async () => {
    const tab = await openTab()
    tab.send({ t: 'r', cols: '120', rows: '40' })
    tab.send({ t: 'r', cols: 120, rows: '40' })

    expect(await tab.handled()).toBe('')
    expect(resizes).toEqual([])
  })

  it('lets more output through for bytes reported as shown, and for nothing else', async () => {
    const tab = await openTab('&acks')
    tab.send({ t: 'i', d: `yes '${LINE}' | head -n ${LINES}\n` })
    const held = await settled(tab)
    expect(held).toBeLessThan(OUTPUT_BYTES)

    for (const frame of [{ t: 'a', n: String(OUTPUT_BYTES) }, { t: 'a' }, { t: 'a', n: null }, { t: 'a', n: [OUTPUT_BYTES] }, { t: 'A', n: OUTPUT_BYTES }, { n: OUTPUT_BYTES }]) tab.send(frame)
    expect(await settled(tab)).toBe(held)

    tab.onOutput = n => tab.send({ t: 'a', n, at: Date.now(), d: 7 })
    tab.send({ t: 'a', n: held, tab: { id: 'a' } })
    await vi.waitFor(() => expect(tab.received).toBe(OUTPUT_BYTES), 10_000)
    expect(tab.open).toBe(true)
  })

  it('is ignored when it is none of the server\'s', async () => {
    const tab = await openTab()
    for (const frame of [
      '{ not json',
      '',
      'echo typed-raw',
      'null',
      '42',
      '"i"',
      'true',
      '[]',
      '[{"t":"i","d":"echo list\\n"}]',
      '{}',
      { d: 'echo no-type\n' },
      { t: 'x', d: 'echo unknown-type\n' },
      { t: 'I', d: 'echo upper-type\n' },
      { t: null, d: 'echo null-type\n' },
      { t: ['i'], d: 'echo list-type\n' },
      { t: 'i' },
      { t: 'i', d: 5 },
      { t: 'i', d: null },
      { t: 'i', d: ['echo list-data\n'] },
      { t: 'i', data: 'echo wrong-key\n' },
    ]) tab.send(frame)

    expect(await tab.handled()).toBe('')
    expect(resizes).toEqual([])
    expect(tab.open).toBe(true)
  })
})
