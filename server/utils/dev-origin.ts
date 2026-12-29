import { createHmac, timingSafeEqual } from 'node:crypto'
import { deriveKey } from '#server/utils/crypto'
import { previewOrigin } from '#server/utils/origin'
import { parsePreviewHost, previewHostname, stripPreviewPrefix } from '#shared/utils/preview-host'

// The label is public (on-demand certificates land in CT logs), so it only
// names the dev origin; access requires the login like every preview host.
// Only fonts are open to anyone who knows their path: browsers request them
// without cookies, and every header that could tell them apart can be forged.

const DEV_LABEL_PREFIX = 'dev-'
const TOKEN_HEX_CHARS = 32
// Exact shape, not the prefix: a repo's own `dev-api.ddev.site` also labels as
// `dev-...` and must keep resolving as a project hostname.
const DEV_LABEL_RE = /^dev-[0-9a-f]{32}$/

let cachedKey: Buffer | undefined
function devOriginKey(): Buffer {
  if (cachedKey) return cachedKey
  cachedKey = deriveKey('knecht-dev-origin', 'hmac-token')
  return cachedKey
}

export function devServerLabel(sessionId: number): string {
  const token = createHmac('sha256', devOriginKey()).update(`dev-server-${sessionId}`).digest('hex')
  return `${DEV_LABEL_PREFIX}${token.slice(0, TOKEN_HEX_CHARS)}`
}

export function looksLikeDevServerLabel(label: string | undefined): label is string {
  return label !== undefined && DEV_LABEL_RE.test(label)
}

export function verifyDevServerLabel(sessionId: number, label: string | undefined): boolean {
  if (!looksLikeDevServerLabel(label)) return false
  const expected = Buffer.from(devServerLabel(sessionId))
  const given = Buffer.from(label)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

export function devServerOrigin(sessionId: number): string | null {
  return previewOrigin(sessionId, devServerLabel(sessionId))
}

// Only the session's own preview origins may read the dev origin with credentials.
export function devServerCorsOrigin(origin: string | undefined, sessionId: number, baseHost: string): string | null {
  if (!origin) return null
  let host: string
  try {
    host = new URL(origin).host
  }
  catch {
    return null
  }
  return isSessionHost(host, sessionId, baseHost) ? origin : null
}

function isSessionHost(host: string, sessionId: number, baseHost: string): boolean {
  return parsePreviewHost(host)?.sessionId === sessionId && stripPreviewPrefix(host) === baseHost
}

// Module scripts and modulepreloads load in CORS mode, which sends cookies only
// same-origin; use-credentials lets the login cookie reach the dev origin.
// Their imports inherit the mode, so marking the entry tags covers the whole graph.
export function credentialDevServerTags(html: string, sessionId: number, baseHost: string): string {
  const devHost = previewHostname(sessionId, baseHost, devServerLabel(sessionId))
  // Browsers keep the first of two duplicate attributes, so this wins over an existing crossorigin.
  const withCredentials = (tag: string) => tag.replace(/^<\w+/, '$& crossorigin="use-credentials"')
  return html.replace(RESOURCE_TAG_RE, (tag) => {
    const isModule = attr(tag, 'type') === 'module' || attr(tag, 'rel') === 'modulepreload'
    const url = attr(tag, 'src') ?? attr(tag, 'href')
    if (!isModule || urlHost(url) !== devHost) return tag
    return withCredentials(tag)
  }).replace(INLINE_SCRIPT_RE, (tag, code: string) =>
    attr(tag, 'type') === 'module' && !attr(tag, 'src') && code.includes(devHost) ? withCredentials(tag) : tag)
}

const FONT_PATH_RE = /^(?:[^%]|%20)+\.(?:woff2?|ttf|otf)$/i

// Any other escape could name a second file to a dev server that decodes it.
export function isFontPath(pathname: string): boolean {
  return FONT_PATH_RE.test(pathname)
}

export function isFontType(contentType: string): boolean {
  return /^(?:font\/|application\/(?:x-)?font)/i.test(contentType)
}

export interface LocalDevServer {
  port: number
  hosts: string[]
  sessionId: number
  baseHost: string | null
}

const RESOURCE_TAG_RE = /<(?:script|link)\b[^>]*>/gi
const INLINE_SCRIPT_RE = /<script\b[^>]*>(?=([\s\S]*?)<\/script>)/gi
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]']
const URL_ORIGIN_RE = /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]+/i

// Framework plugins render the dev server as localhost or as the site's own address
// plus the dev port, which no preview visitor reaches.
export function pointTagsAtDevServer(html: string, dev: LocalDevServer, origin: string): string {
  return html.replace(RESOURCE_TAG_RE, (tag) => {
    const name = urlAttr(tag)
    const url = attr(tag, name)
    if (!url || localUrlKind(url, dev) !== 'dev-port') return tag
    return withAttr(tag, name, url.replace(URL_ORIGIN_RE, origin))
  })
}

export function devServerUseNote(html: string, dev: LocalDevServer, devHost: string | null): string | null {
  const urls = [...html.matchAll(RESOURCE_TAG_RE)]
    .map(([tag]) => attr(tag, urlAttr(tag)))
    .filter((url): url is string => !!url)
  // Previews point these at the dev server's own origin.
  if (urls.some(url => localUrlKind(url, dev) === 'dev-port')) return null
  const loopback = urls.find(url => localUrlKind(url, dev) === 'loopback')
  if (loopback) {
    return `Warning: the start page loads ${loopback}, but the dev server runs on port ${dev.port}. Build that URL from KNECHT_DEV_SERVER_URL, or check the preview port.`
  }
  if (urls.some(url => urlHost(url) === devHost || url.includes('/@vite/client'))) return null
  return `Warning: a dev server runs on port ${dev.port}, but the start page loads nothing from it, so the site probably serves its built assets. Check the framework's dev mode switch (Craft: CRAFT_ENVIRONMENT=dev).`
}

function localUrlKind(url: string, dev: LocalDevServer): 'dev-port' | 'loopback' | null {
  if (!URL_ORIGIN_RE.test(url)) return null
  let parsed: URL
  try {
    parsed = new URL(url, 'http://relative.invalid')
  }
  catch {
    return null
  }
  const loopback = LOOPBACK_HOSTS.includes(parsed.hostname)
  const projectHost = dev.hosts.some(h => h.toLowerCase() === parsed.hostname)
  if (parsed.port === String(dev.port) && (loopback || projectHost)) return 'dev-port'
  // When Knecht itself is served on the dev port, that address is the site and not the dev server.
  const devBase = dev.baseHost?.replace(/(:\d+)?$/, `:${dev.port}`)
  if (devBase && devBase !== dev.baseHost && isSessionHost(parsed.host, dev.sessionId, devBase)) return 'dev-port'
  return loopback ? 'loopback' : null
}

function urlAttr(tag: string): 'src' | 'href' {
  return /^<link/i.test(tag) ? 'href' : 'src'
}

function attrPattern(name: string): RegExp {
  return new RegExp(`(\\s${name}\\s*=\\s*)(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
}

function attr(tag: string, name: string): string | undefined {
  const match = attrPattern(name).exec(tag)
  return match?.[2] ?? match?.[3] ?? match?.[4]
}

function withAttr(tag: string, name: string, value: string): string {
  return tag.replace(attrPattern(name), (_, lead: string, double?: string, single?: string) =>
    `${lead}${double !== undefined ? `"${value}"` : single !== undefined ? `'${value}'` : value}`)
}

function urlHost(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url, 'http://relative.invalid').host
  }
  catch {
    return null
  }
}
