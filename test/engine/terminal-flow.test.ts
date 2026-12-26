import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import wsAdapter from 'crossws/adapters/node'
import { createApp, createRouter, toNodeListener } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeProject, makeRun, makeSession } from '../helpers/db'
import { signIn } from '../helpers/login'

const MB = 1024 * 1024
const LINES = 200_000
const LINE = 'größer als 1 €, 漢字 🚀 und so weiter'
const OUTPUT = createHash('sha1').update(`${LINE}\n`.repeat(LINES)).digest('hex')
const OUTPUT_BYTES = Buffer.byteLength(`${LINE}\n`) * LINES

// The container: a real process whose output waits in its pipe while nobody reads.
vi.mock('#server/daemon/terminal', () => ({
  openRunTerminal: async () => {
    const shell = spawn('sh', { stdio: ['pipe', 'pipe', 'ignore'] })
    const stream = Duplex.from({ readable: shell.stdout, writable: shell.stdin } as never)
    return { stream, resize: () => {}, close: async () => void shell.kill('SIGKILL') }
  },
}))

const terminalRoute = (await import('#server/api/sessions/[id]/terminal')).default

let server: Server
let sessionId: number
const sockets: WebSocket[] = []

beforeEach(async () => {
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
  const hash = createHash('sha1')
  const tab = {
    received: 0,
    onOutput: (_bytes: number) => {},
    ack: (n: number) => socket.send(JSON.stringify({ t: 'a', n })),
    print: () => socket.send(JSON.stringify({ t: 'i', d: `yes '${LINE}' | head -n ${LINES}\n` })),
    digest: () => hash.copy().digest('hex'),
  }
  socket.onmessage = (e) => {
    const data = Buffer.from(e.data as ArrayBuffer)
    hash.update(data)
    tab.received += data.length
    tab.onOutput(data.length)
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

describe('terminal output', () => {
  it('waits in the container until the browser has shown what it got, and then arrives complete', async () => {
    const tab = await openTab('&acks')
    tab.print()
    const ahead = await settled(tab)
    expect(ahead).toBeLessThan(3 * MB)

    tab.onOutput = tab.ack
    tab.ack(ahead)

    await vi.waitFor(() => expect(tab.received).toBe(OUTPUT_BYTES), 10_000)
    expect(tab.digest()).toBe(OUTPUT)
  })

  it('does not wait for a tab from before acks existed', async () => {
    const tab = await openTab()
    tab.print()
    await vi.waitFor(() => expect(tab.received).toBe(OUTPUT_BYTES), 10_000)
    expect(tab.digest()).toBe(OUTPUT)
  })
})
