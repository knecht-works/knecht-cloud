import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp, toNodeListener } from 'h3'
import { expect, it } from 'vitest'
import live from '#server/api/live.get'

it('lets the proxy compress a live stream, but nobody store it', async () => {
  const server = createServer(toNodeListener(createApp().use(live)))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const abort = new AbortController()
  try {
    const { port } = server.address() as AddressInfo
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: abort.signal })
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    expect(res.headers.get('cache-control')).not.toContain('no-transform')
    expect(res.headers.get('cache-control')).toContain('no-store')
  }
  finally {
    abort.abort()
    server.close()
  }
})
