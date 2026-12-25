import { once } from 'node:events'
import { createServer, get, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp, createRouter, defineEventHandler, toNodeListener } from 'h3'
import { expect, it, vi } from 'vitest'
import liveRoute from '#server/api/live.get'
import endEventStreams from '#server/plugins/end-event-streams'

it('shuts down with open tabs once the running requests are answered', async () => {
  const answer = Promise.withResolvers<string>()
  const router = createRouter().get('/live', liveRoute).get('/slow', defineEventHandler(() => answer.promise))
  const server = createServer(toNodeListener(createApp().use(router)))
  endEventStreams({} as never)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const request = async (path: string): Promise<IncomingMessage> => {
    const [res] = await once(get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, agent: false }), 'response')
    return res
  }

  const tab = await request('/live')
  // A cut stream would be an error here, and Safari's engine does not notice one behind a proxy.
  const tabEnded = once(tab.resume(), 'end')
  const slow = request('/slow')
  await vi.waitFor(async () => expect(await new Promise(resolve => server.getConnections((_, n) => resolve(n)))).toBe(2))

  process.emit('SIGTERM')
  const shutDown = new Promise(resolve => server.close(resolve))
  await tabEnded

  answer.resolve('done')
  expect((await slow).statusCode).toBe(200)
  await shutDown
})
