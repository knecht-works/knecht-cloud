import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { connect } from 'node:net'
import type { H3Event } from 'h3'
import { devServerIsPreview, previewTargetPort, readDdevHosts, type DdevHosts } from '#server/daemon/ddev'
import { DEV_SERVER_TIMEOUT_MS } from '#server/daemon/dev-server'
import { resolvePreview, forgetPreview } from '#server/daemon/sandbox'
import { credentialDevServerTags, devServerCorsOrigin, devServerLabel, looksLikeDevServerLabel, pointTagsAtDevServer, verifyDevServerLabel } from '#server/utils/dev-origin'
import { clientGone } from '#server/utils/http'
import { sessionMember } from '#server/utils/member-session'
import { sessionCheckoutDir } from '#server/utils/storage'
import { getSessionRow, touchSessionPreview, updateSession } from '#server/stores/sessions'
import { envTransition, wakeEnv } from '#server/daemon/envs'
import { guestAllowed, shareCookieName, shareTokenValid } from '#server/utils/preview-share'
import { SHARE_PARAM } from '#shared/utils/preview-access'
import { cancellable } from '#shared/utils/run'
import type { Session } from '#server/db/schema'
import { createError, removeResponseHeader, getRequestHeader, getQuery, getRequestURL, setCookie, sendRedirect, setResponseStatus, setResponseHeaders, send } from 'h3'
import { getUserSession, clearUserSession } from '#imports'
import { stripPreviewPrefix, previewLabel, previewHostname } from '#shared/utils/preview-host'

// Two URL modes per session (sessions.urlMode), see internals/docs/preview-contract.md.

const REWRITABLE = /text\/html|text\/css|javascript|json|xml|svg|text\/plain/i

const BRIDGE_SCRIPT = `<script>(function () {
  if (window === window.parent) return
  var dash = location.protocol + '//' + location.host.replace(/^(?:[a-z0-9-]+--)?\\d+\\.preview\\./, '')
  addEventListener('message', function (e) {
    var d = e.data || {}
    if (e.origin !== dash || d.knecht !== 'cmd') return
    if (d.action === 'back') history.back()
    else if (d.action === 'forward') history.forward()
    else if (d.action === 'reload') location.reload()
    else if (d.action === 'go' && typeof d.url === 'string') location.href = d.url
  })
  parent.postMessage({ knecht: 'nav', href: location.href, title: document.title }, dash)
})()</script>`

function injectBridge(html: string): string {
  const openHead = /<head[^>]*>/i.exec(html)
  if (openHead) {
    const at = openHead.index + openHead[0].length
    return html.slice(0, at) + BRIDGE_SCRIPT + html.slice(at)
  }
  return html + BRIDGE_SCRIPT
}

const KNECHT_COOKIE = /^(?:nuxt-session|knecht-share-\d+|knecht-agent-\d+)=/

export function withoutKnechtCookies(header: string | undefined): string | undefined {
  return header?.split(';').map(c => c.trim()).filter(c => c && !KNECHT_COOKIE.test(c)).join('; ') || undefined
}

export async function proxyRunPreview(event: H3Event, sessionId: number, label: string | undefined, internal: boolean, shareCookie?: string): Promise<void> {
  const devOrigin = looksLikeDevServerLabel(label)
  if (devOrigin && !verifyDevServerLabel(sessionId, label)) {
    throw createError({ statusCode: 404, statusMessage: 'Unknown preview host' })
  }
  const session = await getUserSession(event)
  // getUserSession seeds an empty session cookie for cookie-less requests
  // (crossorigin=anonymous fonts, preflights); domain-wide, that would log the
  // operator out of the dashboard.
  removeResponseHeader(event, 'set-cookie')
  // Browsers never send cookies with a preflight, so it is answered here and never reaches the dev server.
  if (devOrigin && event.method === 'OPTIONS' && getRequestHeader(event, 'access-control-request-method')) {
    return answerDevServerPreflight(event, sessionId)
  }
  const env = getSessionRow(sessionId)
  // Nothing is left to protect, and a login would only lead to the same dead end.
  if (!env) return previewGone(event)
  const shared = getQuery(event)[SHARE_PARAM]
  if (typeof shared === 'string') return acceptShareLink(event, env, shared, !!session?.user)
  if (!internal && !guestAllowed(env, shareCookie)) {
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

    // Same re-check as server/middleware/auth.ts: a removed member's cookie is still valid.
    if (!sessionMember(session)) {
      await clearUserSession(event)
      throw createError({ statusCode: 403, statusMessage: 'Membership revoked' })
    }
  }

  const guest = !internal && !session?.user
  if (isWakePoll(event)) return answerWakePoll(event, env, guest, devOrigin)
  if (env.envState === 'stopped' || env.envState === 'archived') return wakePreview(event, env, guest)
  if (env.envState !== 'up') {
    throw createError({ statusCode: 503, statusMessage: 'Environment is not running' })
  }

  const url = getRequestURL(event)
  const hosts = sessionHosts(sessionId)
  const appHost = devOrigin
    ? url.host
    : label
      ? hosts.all.find(h => previewLabel(h) === label)
      : hosts.primary ?? url.host
  if (!appHost) {
    throw createError({ statusCode: 404, statusMessage: 'Unknown preview host' })
  }

  const sandboxAddr = await resolvePreview(sessionId)
  if (!sandboxAddr) {
    throw createError({ statusCode: 503, statusMessage: 'Environment is not running' })
  }

  touchSessionPreview(sessionId)

  const baseHost = stripPreviewPrefix(url.host)
  const rewriteMode = (env.urlMode ?? 'rewrite') === 'rewrite'
  // Longest first so a host that has another as a suffix is never half-rewritten.
  const mappings = hosts.all
    .sort((a, b) => b.length - a.length)
    .map(h => ({
      host: h,
      previewHost: previewHostname(sessionId, baseHost, h === hosts.primary ? undefined : previewLabel(h)),
    }))
  const req = event.node.req
  const res = event.node.res

  const headers = rewriteMode ? rewriteModeRequestHeaders(req.headers, appHost, mappings, url.protocol) : { ...req.headers }
  if (!rewriteMode && String(headers['accept'] ?? '').includes('text/html')) {
    // HTML must arrive uncompressed for the bridge injection.
    headers['accept-encoding'] = 'identity'
  }

  const corsOrigin = devOrigin ? devServerCorsOrigin(req.headers.origin, sessionId, baseHost) : null

  const gone = clientGone(event)
  await new Promise<void>((resolve, reject) => {
    const send = (fresh: boolean) => httpRequest(
      {
        host: sandboxAddr,
        port: previewTargetPort(env, devOrigin),
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers,
        agent: fresh ? false : undefined,
        signal: gone,
      },
      (up) => {
        const type = String(up.headers['content-type'] ?? '')
        const isHtml = /text\/html/i.test(type)
        const rewrite = rewriteMode && !up.headers['content-encoding'] && REWRITABLE.test(type)
        const buffer = rewrite || (!rewriteMode && isHtml && !up.headers['content-encoding'])

        res.statusCode = up.statusCode ?? 502
        for (const [key, value] of Object.entries(up.headers)) {
          if (value === undefined) continue
          const lower = key.toLowerCase()
          if (lower === 'x-frame-options') continue
          if (lower === 'content-security-policy' || lower === 'content-security-policy-report-only') {
            const values = (Array.isArray(value) ? value : [String(value)])
              .map(v => v.replace(/frame-ancestors[^;]*(;\s*|$)/i, '').trim())
              .filter(Boolean)
            if (values.length) res.setHeader(key, values)
            continue
          }
          if (buffer && (lower === 'content-length' || lower === 'transfer-encoding')) continue
          // The site was told https (rewriteModeRequestHeaders), so it marks its
          // cookies Secure, and a browser drops those on a dashboard served over http.
          if (rewriteMode && lower === 'set-cookie' && url.protocol === 'http:') {
            res.setHeader(key, [value].flat().map(withoutSecureFlag))
            continue
          }
          if (rewriteMode && lower === 'location') {
            res.setHeader(key, rewriteUrls(String(value), mappings, url.protocol))
            continue
          }
          if (corsOrigin && (lower === 'access-control-allow-origin' || lower === 'access-control-allow-credentials')) continue
          res.setHeader(key, value)
        }
        if (corsOrigin) {
          res.setHeader('access-control-allow-origin', corsOrigin)
          res.setHeader('access-control-allow-credentials', 'true')
          const vary = [up.headers.vary].flat().filter(Boolean).map(String)
          if (!vary.some(v => /\borigin\b/i.test(v))) vary.push('Origin')
          res.setHeader('vary', vary.join(', '))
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
          let body = Buffer.concat(chunks).toString('utf8')
          // Before rewriteUrls: it ignores ports and would turn host:3000 into the preview host on :3000.
          if (isHtml && !devOrigin && env.previewPort != null) {
            const devHost = previewHostname(sessionId, baseHost, devServerIsPreview(env) ? undefined : devServerLabel(sessionId))
            body = pointTagsAtDevServer(body, { port: env.previewPort, hosts: hosts.all }, `${url.protocol}//${devHost}`)
          }
          if (rewrite) body = rewriteUrls(body, mappings, url.protocol)
          if (isHtml && !devOrigin) body = credentialDevServerTags(body, sessionId, baseHost)
          if (isHtml) body = injectBridge(body)
          const buf = Buffer.from(body, 'utf8')
          res.setHeader('content-length', String(buf.byteLength))
          res.end(buf)
          resolve()
        })
        up.on('error', reject)
      },
    )
    const fail = (e: Error) => {
      if (!gone.aborted) forgetPreview(sessionId)
      reject(e)
    }
    const upstream = send(false)
    upstream.on('error', (e: NodeJS.ErrnoException) => {
      // A dev server whose event loop stalls past its keep-alive timeout (a lint plugin on
      // the first load) closes idle sockets with the next request already sent on them.
      if (upstream.reusedSocket && e.code === 'ECONNRESET' && (req.method === 'GET' || req.method === 'HEAD')) {
        send(true).on('error', fail).end()
        return
      }
      fail(e)
    })
    req.pipe(upstream)
  }).catch((e: NodeJS.ErrnoException) => {
    if (gone.aborted) return
    if (e?.code === 'ECONNREFUSED' || e?.code === 'EHOSTUNREACH' || e?.code === 'ETIMEDOUT') {
      throw createError({ statusCode: 503, statusMessage: 'Environment is starting or failed to boot' })
    }
    throw e
  })
  // Unanswered, h3 would pass the request on to the dashboard's own routes.
  if (gone.aborted) res.end()
}

// The token moves into a cookie on all of the session's preview hosts and leaves the
// URL, so the app never sees it and the address bar can be copied on without it.
function acceptShareLink(event: H3Event, env: Session, token: string, member: boolean): Promise<void> {
  const url = getRequestURL(event)
  if (shareTokenValid(env, token)) {
    // Opening a share link asks for the preview, also when the member who stopped it opens it.
    if (!env.wakeOnVisit) updateSession(env.id, { wakeOnVisit: true })
    const domain = process.env.KNECHT_BASE_DOMAIN
    setCookie(event, shareCookieName(env.id), token, {
      domain: domain ? `preview.${domain}` : undefined,
      path: '/',
      expires: env.shareExpiresAt!,
      httpOnly: true,
      secure: url.protocol === 'https:',
      sameSite: 'lax',
    })
  }
  else if (!member) {
    throw createError({ statusCode: 410, statusMessage: 'This share link has expired' })
  }
  url.searchParams.delete(SHARE_PARAM)
  return sendRedirect(event, url.toString(), 302)
}

function statusPage(title: string, text: string, head = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${head}<title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;background:#0b0b0c;color:#d4d4d8}p{margin:0;max-width:28rem;padding:0 16px;text-align:center}</style></head><body><p>${text}</p></body></html>`
}

const WAKE_POLL_HEADER = 'x-knecht-wake'

// A 4xx means the visitor lost access or the session is gone, which the reload explains. Anything
// else that is not an answer, like a restarting Knecht, is waited out.
const WAKE_SCRIPT = `<script>(function wait() {
  setTimeout(function () {
    fetch('/', { cache: 'no-store', headers: { '${WAKE_POLL_HEADER}': '1' } }).then(function (res) {
      return res.status >= 400 && res.status < 500 ? { state: 'ready' } : res.json()
    }).then(function (answer) {
      if (answer.state === 'ready') return location.reload()
      if (answer.state !== 'stopped') return wait()
      document.title = 'Preview stopped'
      document.querySelector('p').textContent = answer.text
    }).catch(wait)
  }, 1000)
})()</script><noscript><meta http-equiv="refresh" content="10"></noscript>`

const STOPPED_TEXT = 'This preview was stopped. Start it again from its session in Knecht.'
const WAKING_PAGE = statusPage('Starting preview', 'This preview was asleep and is starting now. The page reloads by itself once it is ready, which can take a few minutes.', WAKE_SCRIPT)
const STOPPED_PAGE = statusPage('Preview stopped', STOPPED_TEXT)
const GONE_PAGE = statusPage('Preview no longer available', 'This preview is no longer available.')

function previewGone(event: H3Event): Promise<void> {
  if (!String(getRequestHeader(event, 'accept') ?? '').includes('text/html')) {
    throw createError({ statusCode: 404, statusMessage: 'Session not found' })
  }
  setResponseStatus(event, 404)
  setResponseHeaders(event, { 'cache-control': 'no-store' })
  return send(event, GONE_PAGE, 'text/html; charset=utf-8')
}

// Only a person opening the page wakes it: the HMR ping, polling and assets of a tab left open
// on a stopped preview would otherwise undo every Stop.
function opensPage(event: H3Event): boolean {
  const dest = getRequestHeader(event, 'sec-fetch-dest')
  return dest ? dest === 'document' : String(getRequestHeader(event, 'accept') ?? '').includes('text/html')
}

// A wake queued behind other work has no operation to show yet.
const waking = new Set<number>()

function wakePreview(event: H3Event, env: Session, guest: boolean): Promise<void> {
  if (!opensPage(event)) {
    throw createError({ statusCode: 503, statusMessage: 'Environment is not running' })
  }
  setResponseStatus(event, 503)
  setResponseHeaders(event, { 'cache-control': 'no-store' })
  if (!env.wakeOnVisit && !guest) return send(event, STOPPED_PAGE, 'text/html; charset=utf-8')
  // Only a start under way makes this one needless: behind an archive it queues, as the page never asks again.
  if (!waking.has(env.id) && !cancellable(envTransition(env.id))) {
    waking.add(env.id)
    wakeEnv(env.id, guest)
      .catch(e => console.error(`[preview] waking session ${env.id} failed:`, e))
      .finally(() => waking.delete(env.id))
  }
  setResponseHeaders(event, { 'retry-after': 10 })
  return send(event, WAKING_PAGE, 'text/html; charset=utf-8')
}

export function isWakePoll(event: H3Event): boolean {
  return getRequestHeader(event, WAKE_POLL_HEADER) !== undefined
}

// Answered by Knecht in every state: it never wakes the preview and never reaches the app.
async function answerWakePoll(event: H3Event, env: Session, guest: boolean, devOrigin: boolean): Promise<void> {
  setResponseHeaders(event, { 'cache-control': 'no-store' })
  return send(event, JSON.stringify(await wakeProgress(env, guest, devOrigin)), 'application/json')
}

async function wakeProgress(env: Session, guest: boolean, devOrigin: boolean): Promise<{ state: 'starting' | 'ready' | 'stopped', text?: string }> {
  if (waking.has(env.id) || envTransition(env.id)) return { state: 'starting' }
  if (env.envState !== 'up') {
    const reloadWakes = env.envState !== 'down' && (env.wakeOnVisit || guest)
    return { state: 'stopped', text: reloadWakes ? 'This preview is not running. Reload the page to start it.' : STOPPED_TEXT }
  }
  // An app that never listens ends on the proxy's own error instead of a page that waits forever.
  const givenUp = Date.now() - (env.previewLastSeen?.getTime() ?? 0) > DEV_SERVER_TIMEOUT_MS
  const addr = await resolvePreview(env.id)
  return { state: givenUp || (addr && await listens(addr, previewTargetPort(env, devOrigin))) ? 'ready' : 'starting' }
}

// A bare connection, so the app never sees a request. knecht-forward accepts one even while the
// dev server is down, but closes it right away.
function listens(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 1000 })
    const settle = (open: boolean) => {
      resolve(open)
      socket.destroy()
    }
    socket.once('connect', () => setTimeout(settle, 200, true))
    socket.once('timeout', () => settle(false))
    socket.once('error', () => settle(false))
    socket.once('close', () => settle(false))
    socket.resume()
  })
}

export function rewriteModeRequestHeaders(
  incoming: IncomingHttpHeaders,
  appHost: string,
  mappings: { host: string, previewHost: string }[],
  protocol: string,
): IncomingHttpHeaders {
  // Origin/Referer are mapped too: Craft's CP login rejects a POST whose Origin
  // does not match the Host. identity encoding so the body can be rewritten.
  const headers: IncomingHttpHeaders = { ...incoming, 'host': appHost, 'accept-encoding': 'identity' }
  // The site keeps its own https URL in this mode. Told the request came over
  // http (a dashboard without TLS in front), WordPress redirects its login to
  // that https URL, which is rewritten back to the preview origin, forever.
  headers['x-forwarded-proto'] = 'https'
  for (const key of ['origin', 'referer'] as const) {
    if (!headers[key]) continue
    let value = String(headers[key])
    for (const m of mappings) {
      value = value.replaceAll(`${protocol}//${m.previewHost}`, `http://${m.host}`)
    }
    headers[key] = value
  }
  return headers
}

export function withoutSecureFlag(cookie: string): string {
  return cookie.replace(/;\s*secure(?=\s*(?:;|$))/i, '')
}

// Also matches PHP json_encode's escaped slashes (`https:\/\/host`) at any
// nesting depth and the percent-encoded form inside query strings; the
// replacement mirrors the matched slash so the surrounding encoding survives.
function rewriteUrls(
  text: string,
  mappings: { host: string, previewHost: string }[],
  protocol: string,
): string {
  for (const { host, previewHost } of mappings) {
    const h = RegExp.escape(host)
    text = text
      .replace(
        new RegExp(`(https?:)?((?:\\\\+)?/)(?:\\\\+)?/${h}`, 'gi'),
        (_, scheme: string | undefined, slash: string) =>
          `${scheme ? protocol : ''}${slash}${slash}${previewHost}`,
      )
      .replace(
        new RegExp(`https?%3A%2F%2F${h}`, 'gi'),
        `${protocol.slice(0, -1)}%3A%2F%2F${previewHost.replace(':', '%3A')}`,
      )
  }
  return text
}

const hostsCache = new Map<number, DdevHosts>()

function answerDevServerPreflight(event: H3Event, sessionId: number): void {
  const corsOrigin = devServerCorsOrigin(getRequestHeader(event, 'origin'), sessionId, stripPreviewPrefix(getRequestURL(event).host))
  if (!corsOrigin) throw createError({ statusCode: 403, statusMessage: 'Cross-origin request refused' })
  setResponseHeaders(event, {
    'access-control-allow-origin': corsOrigin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': getRequestHeader(event, 'access-control-request-method') ?? '',
    'access-control-allow-headers': getRequestHeader(event, 'access-control-request-headers') ?? '',
    'vary': 'Origin',
  })
  setResponseStatus(event, 204)
  event.node.res.end()
}

function sessionHosts(sessionId: number): DdevHosts {
  let hosts = hostsCache.get(sessionId)
  if (!hosts || !hosts.all.length) {
    hosts = readDdevHosts(sessionCheckoutDir(sessionId))
    hostsCache.set(sessionId, hosts)
  }
  return hosts
}
