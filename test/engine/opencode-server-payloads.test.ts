import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpencodeServerHandle, ServerEvent } from '#server/daemon/opencode-server'

const { acquireOpencodeServer, closeAllOpencodeServers } = await import('#server/daemon/opencode-server')

const MODELS = { data: [{ id: 'claude-sonnet-4-5', providerID: 'anthropic', name: 'Sonnet', limit: { context: 200_000, output: 64_000 } }] }

interface Peer {
  port: number
  answers: Record<string, { status: number, body: string }>
  emit: (data: string) => void
  raw: (frame: string) => void
  close: () => Promise<void>
}

// What Knecht talks to: an HTTP server with an event stream, as `opencode serve` is one.
async function startPeer(): Promise<Peer> {
  const streams = new Set<ServerResponse>()
  const peer: Peer = {
    port: 0,
    answers: { 'GET /api/model': { status: 200, body: JSON.stringify(MODELS) } },
    raw: frame => streams.forEach(res => res.write(frame)),
    emit: data => peer.raw(`data: ${data}\n\n`),
    close: async () => {
      http.closeAllConnections()
      await new Promise(resolve => http.close(resolve))
    },
  }
  const http = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]
    if (path === '/api/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      streams.add(res)
      res.write(`data: ${JSON.stringify({ id: 'evt_1', type: 'server.connected', data: { stream: 'bfc57376' } })}\n\n`)
      return
    }
    const answer = peer.answers[`${req.method} ${path}`] ?? { status: 404, body: '' }
    res.writeHead(answer.status, { 'Content-Type': 'application/json' })
    res.end(answer.body)
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  peer.port = (http.address() as AddressInfo).port
  return peer
}

let poolKey = 90_000
const peers: Peer[] = []

function acquire(stdout: PassThrough) {
  let exit!: (code: number) => void
  const exited = new Promise<number>((resolve) => {
    exit = resolve
  })
  const stdin = new PassThrough()
  stdin.on('finish', () => exit(0))
  return acquireOpencodeServer({
    poolKey: poolKey++,
    fingerprint: 'f',
    configHash: 'c',
    host: '127.0.0.1',
    cwd: '/var/www/html',
    spawn: () => ({ stdin, stdout, stderr: new PassThrough(), exited, kill: () => exit(137) }),
  })
}

async function connect(startup?: (port: number) => string[]): Promise<{ peer: Peer, server: OpencodeServerHandle }> {
  const peer = await startPeer()
  peers.push(peer)
  const stdout = new PassThrough()
  const acquiring = acquire(stdout)
  for (const line of startup?.(peer.port) ?? [JSON.stringify({ url: `http://0.0.0.0:${peer.port}` })]) stdout.write(`${line}\n`)
  return { peer, server: await acquiring }
}

afterEach(async () => {
  await closeAllOpencodeServers()
  await Promise.all(peers.splice(0).map(peer => peer.close()))
})

describe('the line opencode announces its address with', () => {
  it('is found after other startup output, with fields Knecht does not know', async () => {
    const { peer, server } = await connect(port => [
      'Performing one time database migration...',
      '',
      '{ not json',
      'null',
      '42',
      '"http://0.0.0.0:1"',
      '[{"url":"http://0.0.0.0:1"}]',
      '{}',
      '{"level":"info","message":"starting"}',
      '{"url":5}',
      '{"url":""}',
      '{"url":null}',
      '{"url":"not a url"}',
      JSON.stringify({ url: `http://0.0.0.0:${port}`, version: '2.5.0', pid: 12, listen: { hostname: '0.0.0.0' } }),
      '{"url":"http://0.0.0.0:1"}',
    ])

    expect(server.baseUrl).toBe(`http://127.0.0.1:${peer.port}`)
  })

  it('never comes when opencode ends first', async () => {
    const stdout = new PassThrough()
    const acquiring = acquire(stdout)
    stdout.write('null\n{"url":7}\n')
    stdout.end()

    await expect(acquiring).rejects.toThrow('opencode server closed stdout before announcing its URL')
  })
})

describe('an answer of opencode', () => {
  const ANSWERS: [string, string][] = [
    ['a session', '{"data":{"id":"ses_d2df14a43ffeq2QaDYTNhasS4z","projectID":"aa408da0","cost":0,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1798820509138,"updated":1798820509138},"location":{"directory":"/var/www/html"}}}'],
    ['no active sessions', '{"data":{}}'],
    ['the active sessions, without an envelope', '{"ses_1":{"type":"busy"},"ses_2":{"type":"retry","attempt":2}}'],
    ['a list', '[{"id":"m1"},{"id":"m2","extra":[1,null,"x"]}]'],
    ['a string', '"ok"'],
    ['a number', '7'],
    ['true', 'true'],
    ['null', 'null'],
  ]
  it.each(ANSWERS)('comes back as it was sent: %s', async (_name, body) => {
    const { peer, server } = await connect()
    peer.answers['GET /api/thing'] = { status: 200, body }

    expect(await server.request('GET', '/api/thing')).toEqual(JSON.parse(body))
  })

  it('is nothing when it has no body', async () => {
    const { peer, server } = await connect()
    peer.answers['POST /api/empty'] = { status: 200, body: '' }
    peer.answers['POST /api/no-content'] = { status: 204, body: '' }

    expect(await server.request('POST', '/api/empty', {})).toBeUndefined()
    expect(await server.request('POST', '/api/no-content', {})).toBeUndefined()
  })

  it('fails the request when it is not JSON', async () => {
    const { peer, server } = await connect()
    peer.answers['GET /api/thing'] = { status: 200, body: '<html>Bad gateway</html>' }

    await expect(server.request('GET', '/api/thing')).rejects.toBeInstanceOf(SyntaxError)
  })

  it('gives the model limits', async () => {
    const { server } = await connect()

    await vi.waitFor(() => expect([...server.modelLimits]).toEqual([['anthropic/claude-sonnet-4-5', 200_000]]))
  })
})

describe('an error of opencode', () => {
  const ERRORS: [string, string, string][] = [
    ['its message', '{"message":"Session not found"}', 'Session not found'],
    ['its message, as opencode 2.5 words a missing session', '{"_tag":"SessionNotFoundError","sessionID":"ses_doesnotexist","message":"Session not found: ses_doesnotexist"}', 'Session not found: ses_doesnotexist'],
    ['its message, as opencode 2.5 words a wrong password', '{"_tag":"UnauthorizedError","message":"Authentication required"}', 'Authentication required'],
    ['its message, with fields Knecht does not know', '{"name":"NotFoundError","message":"Session not found","data":{"sessionID":"ses_1"},"errors":[{"path":["id"]}]}', 'Session not found'],
    ['no message', '{"name":"UnknownError","data":{"message":"boom"}}', 'HTTP 500'],
    ['an empty message', '{"message":""}', 'HTTP 500'],
    ['a message that is no text', '{"message":{"text":"boom"}}', 'HTTP 500'],
    ['an empty object', '{}', 'HTTP 500'],
    ['no body', '', 'HTTP 500'],
    ['a body of blanks', '  \n', 'HTTP 500'],
    ['text', ' Internal Server Error\n', 'Internal Server Error'],
    ['HTML', '<html>Bad gateway</html>', '<html>Bad gateway</html>'],
    ['cut off JSON', '{"message":"Session not fo', '{"message":"Session not fo'],
    ['null', 'null', 'null'],
    ['a JSON string', '"boom"', '"boom"'],
    ['a JSON number', '42', '42'],
    ['a JSON boolean', 'false', 'false'],
    ['a JSON list', '[{"message":"boom"}]', '[{"message":"boom"}]'],
  ]
  it.each(ERRORS)('fails the request with what it says: %s', async (_name, body, message) => {
    const { peer, server } = await connect()
    peer.answers['GET /api/thing'] = { status: 500, body }

    const error = await server.request('GET', '/api/thing').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(message)
  })
})

describe('the events of opencode', () => {
  async function received(frames: (peer: Peer) => void): Promise<ServerEvent[]> {
    const { peer, server } = await connect()
    const events: ServerEvent[] = []
    server.setEventListener({ onEvent: event => events.push(event), onReconnect: () => {}, onDisconnect: () => {} })
    frames(peer)
    peer.emit('{"type":"test.end"}')
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'test.end' }))
    return events.slice(0, -1)
  }

  it('reach the turn as they were sent, with fields Knecht does not know', async () => {
    const events = [
      { id: 'evt_2d20eb5d2001fUQgX7TDhzVa2T', created: 1_798_820_509_138, type: 'session.created', location: { directory: '/var/www/html' }, data: { sessionID: 'ses_1', slug: 'gentle-harbor', version: '2.5.0', projectID: 'aa408da0', location: { directory: '/var/www/html' }, subpath: '' }, durable: { aggregateID: 'ses_1', seq: 0, version: 1 } },
      { id: 'evt_2d20ebe98001NwK6g8dekdVT8D', created: 1_798_820_511_384, type: 'models-dev.refreshed', data: {} },
      { type: 'session.execution.started', created: 1_767_225_600_000, data: { sessionID: 'ses_1' } },
      { type: 'session.text.delta', data: { sessionID: 'ses_1', assistantMessageID: 'm0', delta: 'Hel', index: 0 }, id: 'evt_1', seq: 7 },
      { type: 'session.tool.called', data: { sessionID: 'ses_1', id: 't1', name: 'shell', input: { command: 'ls', nested: [1, null, { a: true }] } } },
      { type: 'session.step.ended', data: { sessionID: 'ses_1', finish: 'stop', cost: 0.01, tokens: { input: 3, output: 5, cache: { read: 1, write: 0 } } } },
      { type: 'brand.new.event', data: { anything: ['goes'] }, properties: null },
      { type: 'no.data' },
      { type: '' },
    ]

    expect(await received(peer => events.forEach(event => peer.emit(JSON.stringify(event))))).toEqual(events)
  })

  it('reach the turn with a type alone, whatever the rest looks like', async () => {
    const events = [
      { type: 'session.text.delta', data: 7 },
      { type: 'session.text.delta', data: null, created: 'yesterday' },
      { type: 'session.text.delta', data: ['list'] },
    ]

    expect(await received(peer => events.forEach(event => peer.emit(JSON.stringify(event))))).toEqual(events)
  })

  it('are read from frames with several data lines, CRLF and other fields', async () => {
    const events = await received((peer) => {
      peer.raw('event: message\nid: 3\ndata: {"type":"a",\ndata: "data":{"n":1}}\n\n')
      peer.raw('data:{"type":"b"}\r\n\r\n')
    })

    expect(events).toEqual([{ type: 'a', data: { n: 1 } }, { type: 'b' }])
  })

  it('count a comment frame as a heartbeat and the repeated welcome as nothing', async () => {
    const events = await received((peer) => {
      peer.raw(': heartbeat\n\n')
      peer.emit('{"type":"server.connected","data":{}}')
      peer.raw('event: ping\n\n')
    })

    expect(events).toEqual([{ type: 'server.heartbeat' }])
  })

  it('are skipped when they are not an event', async () => {
    const events = await received((peer) => {
      for (const data of ['{ not json', '', 'null', '42', '"session.text.delta"', 'true', '[]', '[{"type":"a"}]', '{}', '{"data":{"sessionID":"ses_1"}}', '{"type":5}', '{"type":null}', '{"type":["a"]}', '{"type":{"name":"a"}}']) {
        peer.emit(data)
      }
      peer.emit('{"type":"kept"}')
    })

    expect(events).toEqual([{ type: 'kept' }])
  })
})
