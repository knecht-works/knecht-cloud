import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { previewTargetPort, readDdevHosts } from '#server/daemon/ddev'
import { resolvePreview } from '#server/daemon/sandbox'
import { previewOrigin } from '#server/utils/origin'
import { hasPreviewTarget } from '#server/utils/preview-target'
import { sessionCheckoutDir } from '#server/utils/storage'
import { requireProject } from '#server/stores/projects'
import { requireSession } from '#server/stores/sessions'

const POLL_MS = 2_000
const MAX_REDIRECTS = 5
// The first request of a dev server compiles the page.
const REQUEST_TIMEOUT_MS = 60_000
const STARTING_TIMEOUT_MS = 90_000
const ERROR_TIMEOUT_MS = 10_000

// Dev servers and proxies answer with these while the app behind them starts.
const STARTING_STATUSES = [502, 503, 504]

export async function requireStartPage(sessionId: number, signal?: AbortSignal, { startingMs = STARTING_TIMEOUT_MS, errorMs = ERROR_TIMEOUT_MS } = {}): Promise<void> {
  const session = requireSession(sessionId)
  if (!hasPreviewTarget(session, requireProject(session.projectId))) throw new Error('The project has no page to show: it needs a dev server and its port.')
  const previewHost = new URL(previewOrigin(sessionId) ?? 'http://localhost').host
  const host = session.urlMode === 'env' ? previewHost : readDdevHosts(sessionCheckoutDir(sessionId)).primary ?? previewHost
  const since = Date.now()
  while (true) {
    signal?.throwIfAborted()
    const addr = await resolvePreview(sessionId)
    const status = addr ? await pageStatus(addr, previewTargetPort(session), host, '/', signal) : null
    if (status !== null && status < 500) return
    const starting = status === null || STARTING_STATUSES.includes(status)
    if (Date.now() - since >= (starting ? startingMs : errorMs)) {
      throw new Error(status === null ? 'The start page does not answer.' : `The start page answers with an error (HTTP ${status}).`)
    }
    await sleep(POLL_MS, undefined, { signal })
  }
}

// Whatever host a redirect names, the request stays inside the web container.
async function pageStatus(addr: string, port: number, host: string, path: string, signal: AbortSignal | undefined, hops = MAX_REDIRECTS): Promise<number | null> {
  const page = await new Promise<{ status: number, location: string | undefined } | null>((resolve) => {
    const req = request({
      host: addr,
      port,
      path,
      signal,
      headers: { 'host': host, 'accept': 'text/html', 'x-forwarded-host': host, 'x-forwarded-proto': 'https' },
    }, (res) => {
      resolve({ status: res.statusCode ?? 500, location: res.headers.location })
      res.destroy()
    })
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy())
    req.on('error', () => resolve(null))
    req.end()
  })
  if (!page?.location || page.status < 300 || page.status >= 400 || !hops) return page?.status ?? null
  const next = URL.parse(page.location, `https://${host}${path}`)
  return next ? pageStatus(addr, port, next.host, `${next.pathname}${next.search}`, signal, hops - 1) : page.status
}
