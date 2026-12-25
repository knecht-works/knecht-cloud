import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { defineEventHandler, removeResponseHeader, setResponseHeaders } from 'h3'
import { isPreviewHost } from '#shared/utils/preview-host'
import { sharedIdeScript } from '#server/utils/ide-scripts'

export default defineEventHandler(async (event) => {
  if (!event.path.startsWith('/stable-') || !['GET', 'HEAD'].includes(event.method)) return
  if (isPreviewHost((event.node.req.headers.host ?? '').split(':')[0] ?? '')) return
  const file = sharedIdeScript(event.path)
  const info = file && await stat(file).catch(() => null)
  if (!file || !info || !info.isFile()) return
  // nuxt-auth-utils seeds an empty session cookie on every request; a cacheable response must not carry one.
  removeResponseHeader(event, 'set-cookie')
  setResponseHeaders(event, {
    'content-type': 'text/javascript; charset=utf-8',
    'content-length': info.size,
    'x-content-type-options': 'nosniff',
    'cache-control': 'public, max-age=31536000, immutable',
    'access-control-allow-origin': '*',
  })
  if (event.method === 'HEAD') return void event.node.res.end()
  // Not h3's sendStream: it keeps the file open when the browser leaves. Then there is also nobody to tell about the error.
  await pipeline(createReadStream(file), event.node.res).catch(() => {})
})
