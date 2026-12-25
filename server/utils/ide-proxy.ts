import { request as httpRequest } from 'node:http'
import type { H3Event } from 'h3'
import { devServerIsPreview } from '#server/daemon/ddev'
import { PREVIEW_FORWARD_PORT, stripPreviewPrefix, parsePreviewHost } from '#shared/utils/preview-host'
import { devServerCorsOrigin, looksLikeDevServerLabel, verifyDevServerLabel } from '#server/utils/dev-origin'
import { IDE_DEFAULT_SETTINGS, IDE_PORT, withIdeTokenCookie } from '#server/daemon/ide'
import { forgetPreview } from '#server/daemon/sandbox'
import { resolveSessionContainerIp, sessionContainer } from '#server/daemon/session-sandbox'
import { clientGone } from '#server/utils/http'
import { sessionMember } from '#server/utils/member-session'
import { isForeignOrigin } from '#server/utils/origin'
import { knownSessionService, type SessionService } from '#server/utils/session-services'
import { getSessionRow, touchSessionPreview } from '#server/stores/sessions'
import { cookieValue, guestAllowed, shareCookieName } from '#server/utils/preview-share'
import { agentCookieName, isPreviewAuthToken } from '#server/utils/preview-fetch'
import { getUserSession, clearUserSession } from '#imports'
import { removeResponseHeader, getRequestURL, getRequestHeader, createError, setCookie, sendRedirect } from 'h3'

// Route-based ws handlers cannot serve the workbench's arbitrary paths, so
// wrapWebsocketResolve intercepts h3's ws route resolution instead.

const IDE_LABEL = 'ide'

function bumpPreviewSeen(sessionId: number): void {
  touchSessionPreview(sessionId)
}

export function proxyRunIde(event: H3Event, sessionId: number): Promise<void> {
  return proxyToContainer(event, sessionId, {
    container: sessionContainer(sessionId),
    port: IDE_PORT,
    cookie: header => withIdeTokenCookie(header, sessionId),
    html: injectIdeDefaults,
    notRunning: 'The IDE is not running. Open it from the run page.',
  })
}

export function proxyRunService(event: H3Event, sessionId: number, service: SessionService): Promise<void> {
  return proxyToContainer(event, sessionId, {
    container: service.container,
    port: service.port,
    notRunning: `${service.label} is not reachable in this environment.`,
  })
}

interface ContainerTarget {
  container: string
  port: number
  cookie?: (header: string | undefined) => string | undefined
  html?: (html: string) => string
  notRunning: string
}

async function proxyToContainer(event: H3Event, sessionId: number, target: ContainerTarget): Promise<void> {
  const session = await getUserSession(event)
  // The session read must never write a session cookie (see preview-proxy.ts).
  removeResponseHeader(event, 'set-cookie')
  if (!session?.user) {
    const reqUrl = getRequestURL(event)
    if (!String(getRequestHeader(event, 'accept') ?? '').includes('text/html')) {
      throw createError({ statusCode: 401, statusMessage: 'Login required' })
    }
    const baseHost = stripPreviewPrefix(reqUrl.host)
    setCookie(event, 'knecht-redirect', `${reqUrl.protocol}//${reqUrl.host}${reqUrl.pathname}${reqUrl.search}`, {
      domain: process.env.KNECHT_BASE_DOMAIN || undefined,
      path: '/',
      maxAge: 600,
      sameSite: 'lax',
    })
    return sendRedirect(event, `${reqUrl.protocol}//${baseHost}/login`, 302)
  }
  if (!sessionMember(session)) {
    await clearUserSession(event)
    throw createError({ statusCode: 403, statusMessage: 'Membership revoked' })
  }

  const env = getSessionRow(sessionId)
  if (!env) throw createError({ statusCode: 404, statusMessage: 'Session not found' })
  if (env.envState !== 'up') {
    throw createError({ statusCode: 503, statusMessage: 'Environment is not running' })
  }
  const ip = await resolveSessionContainerIp(sessionId, target.container)
  if (!ip) throw createError({ statusCode: 503, statusMessage: 'Environment is not running' })

  bumpPreviewSeen(sessionId)

  const url = getRequestURL(event)
  const req = event.node.req
  const res = event.node.res
  const wantsHtml = !!target.html && String(getRequestHeader(event, 'accept') ?? '').includes('text/html')
  const headers = { ...req.headers }
  if (target.cookie) headers.cookie = target.cookie(req.headers.cookie)
  if (wantsHtml) headers['accept-encoding'] = 'identity'
  const gone = clientGone(event)
  await new Promise<void>((resolve, reject) => {
    const upstream = httpRequest(
      { host: ip, port: target.port, method: req.method, path: `${url.pathname}${url.search}`, headers, signal: gone },
      (up) => {
        const isHtml = /text\/html/i.test(String(up.headers['content-type'] ?? ''))
        const buffer = wantsHtml && isHtml && !up.headers['content-encoding']
        res.statusCode = up.statusCode ?? 502
        for (const [key, value] of Object.entries(up.headers)) {
          if (value === undefined) continue
          if (buffer && (key.toLowerCase() === 'content-length' || key.toLowerCase() === 'transfer-encoding')) continue
          res.setHeader(key, value)
        }
        if (!buffer) {
          up.pipe(res)
          up.on('end', () => resolve())
          up.on('error', reject)
          return
        }
        const chunks: Buffer[] = []
        up.on('data', (c: Buffer) => chunks.push(c))
        up.on('end', () => {
          const body = Buffer.from(target.html!(Buffer.concat(chunks).toString('utf8')), 'utf8')
          res.setHeader('content-length', String(body.byteLength))
          res.end(body)
          resolve()
        })
        up.on('error', reject)
      },
    )
    upstream.on('error', (e) => {
      if (!gone.aborted) forgetPreview(sessionId)
      reject(e)
    })
    req.pipe(upstream)
  }).catch((e: NodeJS.ErrnoException) => {
    if (gone.aborted) return
    if (e?.code === 'ECONNREFUSED' || e?.code === 'EHOSTUNREACH' || e?.code === 'ETIMEDOUT') {
      throw createError({ statusCode: 503, statusMessage: target.notRunning })
    }
    throw e
  })
  // Unanswered, h3 would pass the request on to the dashboard's own routes.
  if (gone.aborted) res.end()
}

// The web workbench reads default overrides only from the top-level
// `configurationDefaults` of its boot meta tag; the one under
// `productConfiguration` reaches the product service but nothing consumes it.
const decodeAttr = (v: string): string => v.replaceAll('&quot;', '"').replaceAll('&amp;', '&')
const encodeAttr = (v: string): string => v.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

function injectIdeDefaults(html: string): string {
  return html.replace(
    /(id="vscode-workbench-web-configuration"[^>]*data-settings=")([^"]*)(")/,
    (match, pre: string, encoded: string, post: string) => {
      try {
        const cfg = JSON.parse(decodeAttr(encoded)) as { configurationDefaults?: Record<string, unknown> }
        cfg.configurationDefaults = {
          ...cfg.configurationDefaults,
          ...IDE_DEFAULT_SETTINGS,
        }
        return pre + encodeAttr(JSON.stringify(cfg)) + post
      }
      catch {
        return match
      }
    },
  )
}

// The upgrade request shape differs per adapter (node vs dev).
function upgradeHeader(source: { headers?: unknown, request?: { headers?: unknown } }, name: string): string {
  const headers = source.headers ?? source.request?.headers
  if (!headers) return ''
  if (headers instanceof Headers) return headers.get(name) ?? ''
  return String((headers as Record<string, unknown>)[name] ?? '')
}

function upgradeHost(source: { headers?: unknown, request?: { headers?: unknown } }): string {
  return upgradeHeader(source, 'host')
}

// Vite only completes an HMR upgrade that carries the `vite-hmr` subprotocol.
function upgradeProtocols(source: { headers?: unknown, request?: { headers?: unknown } }): string[] {
  return upgradeHeader(source, 'sec-websocket-protocol').split(',').map(p => p.trim()).filter(Boolean)
}

interface WsTarget {
  sessionId: number
  port: number
  devOrigin: boolean
  app: boolean
  container?: string
}

function wsTarget(source: { headers?: unknown, request?: { headers?: unknown } }): WsTarget | null {
  const host = upgradeHost(source).split(':')[0] ?? ''
  const ref = parsePreviewHost(host)
  if (!ref) return null
  if (ref.label === IDE_LABEL) return { sessionId: ref.sessionId, port: IDE_PORT, devOrigin: false, app: false }
  if (looksLikeDevServerLabel(ref.label)) {
    if (!verifyDevServerLabel(ref.sessionId, ref.label)) return null
    return { sessionId: ref.sessionId, port: PREVIEW_FORWARD_PORT, devOrigin: true, app: true }
  }
  const service = ref.label ? knownSessionService(ref.sessionId, ref.label) : undefined
  if (service) return { sessionId: ref.sessionId, port: service.port, devOrigin: false, app: false, container: service.container }
  if (ref.label) return null
  const session = getSessionRow(ref.sessionId)
  return session && devServerIsPreview(session) ? { sessionId: ref.sessionId, port: PREVIEW_FORWARD_PORT, devOrigin: false, app: true } : null
}

const MAX_QUEUE_BYTES = 4 * 1024 * 1024

interface Pipe {
  backend: WebSocket | null
  queue: (string | Uint8Array<ArrayBuffer>)[]
  queueBytes: number
  sessionId: number
  lastBump: number
}
const pipes = new Map<string, Pipe>()

// Frame types must be preserved: the workbench protocol is binary.
const pipeWsHooks = {
  async upgrade(request: { headers?: unknown, url?: string }) {
    const target = wsTarget(request)
    const origin = upgradeHeader(request, 'origin')
    const host = upgradeHost(request)
    // The dev origin's HMR socket is opened by a page on another preview host of the same session.
    const fromSessionPage = target?.devOrigin === true
      && devServerCorsOrigin(origin, target.sessionId, stripPreviewPrefix(host)) !== null
    if (isForeignOrigin(origin, host) && !fromSessionPage) {
      throw createError({ statusCode: 403, statusMessage: 'Cross-origin request refused' })
    }
    const env = target === null
      ? null
      : getSessionRow(target.sessionId)
    const cookies = upgradeHeader(request, 'cookie')
    const appGuest = target?.app && env
      && (guestAllowed(env, cookieValue(cookies, shareCookieName(env.id))) || isPreviewAuthToken(cookieValue(cookies, agentCookieName(env.id)), env.id))
    if (!appGuest) {
      // Without a session cookie getUserSession tries to create one, which an upgrade cannot.
      const session = cookieValue(cookies, 'nuxt-session') === undefined
        ? null
        : await getUserSession(request as Parameters<typeof getUserSession>[0])
      if (!session?.user) {
        throw createError({ statusCode: 401, statusMessage: 'Login required' })
      }
      if (!sessionMember(session)) {
        throw createError({ statusCode: 403, statusMessage: 'Membership revoked' })
      }
    }
    if (!env || env.envState !== 'up') {
      throw createError({ statusCode: 409, statusMessage: 'Environment is not running' })
    }
  },

  async open(peer: { id: string, request?: { url?: string, headers?: unknown }, send: (data: unknown) => void, close: (code?: number, reason?: string) => void }) {
    const target = wsTarget(peer.request ?? {})
    if (target === null) return peer.close(1011, 'Environment is not running')
    const { sessionId, port, container } = target
    // Register the pipe before the await: crossws does not await this hook, so
    // early frames (a reconnect after a restart) must queue instead of dropping.
    const pipe: Pipe = { backend: null, queue: [], queueBytes: 0, sessionId, lastBump: 0 }
    pipes.set(peer.id, pipe)
    const ip = await resolveSessionContainerIp(sessionId, container)
    if (pipes.get(peer.id) !== pipe) return
    if (!ip) {
      pipes.delete(peer.id)
      return peer.close(1011, 'Environment is not running')
    }
    const path = (() => {
      try {
        const url = new URL(peer.request?.url ?? '/', 'http://localhost')
        return `${url.pathname}${url.search}`
      }
      catch {
        return '/'
      }
    })()
    const backend = new WebSocket(`ws://${ip}:${port}${path}`, upgradeProtocols(peer.request ?? {}))
    backend.binaryType = 'arraybuffer'
    pipe.backend = backend
    backend.onopen = () => {
      for (const frame of pipe.queue) backend.send(frame)
      pipe.queue = []
      pipe.queueBytes = 0
    }
    backend.onmessage = (e: MessageEvent<ArrayBuffer | string>) => {
      peer.send(typeof e.data === 'string' ? e.data : new Uint8Array(e.data))
    }
    backend.onclose = () => peer.close()
    backend.onerror = () => peer.close(1011, 'Upstream connection failed')
  },

  message(peer: { id: string, close: (code?: number, reason?: string) => void }, message: { rawData?: unknown, text: () => string, uint8Array: () => Uint8Array }) {
    const pipe = pipes.get(peer.id)
    if (!pipe) return
    const data = message.uint8Array() as Uint8Array<ArrayBuffer>
    if (pipe.backend?.readyState === WebSocket.OPEN) {
      pipe.backend.send(data)
    }
    else {
      if (pipe.queueBytes + data.byteLength > MAX_QUEUE_BYTES) {
        pipes.delete(peer.id)
        if (pipe.backend && pipe.backend.readyState <= WebSocket.OPEN) pipe.backend.close()
        peer.close(1009, 'Queue limit exceeded')
        return
      }
      pipe.queue.push(data)
      pipe.queueBytes += data.byteLength
    }
    const now = Date.now()
    if (now - pipe.lastBump > 30_000) {
      pipe.lastBump = now
      bumpPreviewSeen(pipe.sessionId)
    }
  },

  close(peer: { id: string }) {
    const pipe = pipes.get(peer.id)
    pipes.delete(peer.id)
    if (pipe?.backend && pipe.backend.readyState <= WebSocket.OPEN) pipe.backend.close()
  },
}

export function wrapWebsocketResolve(h3App: { websocket: { resolve: (info: never) => unknown } }): void {
  const ws = h3App.websocket
  const original = ws.resolve.bind(ws)
  ws.resolve = (info: never) => {
    if (wsTarget(info) !== null) return pipeWsHooks
    return original(info)
  }
}

export function isIdeLabel(label: string | undefined): boolean {
  return label === IDE_LABEL
}
