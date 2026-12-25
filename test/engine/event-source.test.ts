import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp, createRouter, toNodeListener } from 'h3'
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest'
import { openEventSource } from '~/utils/event-source'
import runLogRoute from '#server/api/runs/[id]/log.get'
import { appendRunLog } from '#server/stores/runs'
import { makeProject, makeRun } from '../helpers/db'

describe.concurrent('reading a run log through a proxy', () => {
  // No jitter: the shortest wait, and a known one.
  beforeAll(() => void vi.spyOn(Math, 'random').mockReturnValue(0))
  afterAll(() => void vi.restoreAllMocks())

  // Answers like Caddy: the status while Knecht is down, the route once it is up.
  async function openLog(runId: number, { onTestFinished }: TestContext) {
    const knecht = toNodeListener(createApp().use(createRouter().get('/api/runs/:id/log', runLogRoute)))
    const proxy = { down: 0, requests: 0, log: '' }
    const server = createServer((req, res) => {
      proxy.requests++
      if (proxy.down) res.writeHead(proxy.down).end()
      else void knecht(req, res)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const source = openEventSource(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/runs/${runId}/log`, {
      log: e => proxy.log += JSON.parse(e.data),
    })
    onTestFinished(() => {
      source.close()
      server.closeAllConnections()
      server.close()
    })
    return { proxy, close: () => source.close(), dropConnections: () => server.closeAllConnections() }
  }

  it('picks the log up where it stopped after a restart answered 502', async (ctx) => {
    const run = makeRun(makeProject(), [])
    appendRunLog(run.id, 'größe\n')
    const { proxy, dropConnections } = await openLog(run.id, ctx)
    await vi.waitFor(() => expect(proxy.log).toBe('größe\n'), 5_000)

    proxy.down = 502
    dropConnections()
    appendRunLog(run.id, 'while down\n')
    await vi.waitFor(() => expect(proxy.requests).toBeGreaterThanOrEqual(3), 15_000)
    proxy.down = 0

    await vi.waitFor(() => expect(proxy.log).toBe('größe\nwhile down\n'), 10_000)
    appendRunLog(run.id, 'after\n')
    await vi.waitFor(() => expect(proxy.log).toBe('größe\nwhile down\nafter\n'), 5_000)
  }, 30_000)

  it.for([401, 404])('gives up once the server answers %i', { timeout: 30_000 }, async (status, ctx) => {
    const run = makeRun(makeProject(), [])
    const { proxy, dropConnections } = await openLog(run.id, ctx)
    await vi.waitFor(() => expect(proxy.requests).toBe(1), 5_000)
    proxy.down = status
    dropConnections()
    await vi.waitFor(() => expect(proxy.requests).toBe(3), 15_000)
    await new Promise(resolve => setTimeout(resolve, 3_000))
    expect(proxy.requests).toBe(3)
  })

  it('stays closed when closed while the server is down', async (ctx) => {
    const run = makeRun(makeProject(), [])
    const { proxy, close, dropConnections } = await openLog(run.id, ctx)
    await vi.waitFor(() => expect(proxy.requests).toBe(1), 5_000)
    proxy.down = 502
    dropConnections()
    await vi.waitFor(() => expect(proxy.requests).toBe(2), 15_000)
    close()
    proxy.down = 0
    await new Promise(resolve => setTimeout(resolve, 3_000))
    expect(proxy.requests).toBe(2)
  }, 30_000)
})
