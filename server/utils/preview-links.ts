import type { Session } from '#server/db/schema'
import { isOwnPreviewUrl, PREVIEW_AUTH_HEADER, previewAuthToken } from '#server/utils/preview-fetch'
import { sessionPreviewUrl } from '#server/utils/preview-target'
import { parsePreviewHost, previewLabel } from '#shared/utils/preview-host'

export interface BrokenLink {
  url: string
  reason: string
}

const URL_RE = /https?:\/\/[^\s<>()[\]`"']+/g
const MARKDOWN_LINK_RE = /\[([^\]]*)\]\((https?:\/\/[^\s<>()[\]`"']+)\)/g
const CHECK_TIMEOUT_MS = 10_000

// A sentence may end right after a bare URL.
function trimUrl(match: string): string {
  return match.replace(/[.,;:!?]+$/, '')
}

export async function brokenPreviewLinks(session: Session, text: string): Promise<BrokenLink[]> {
  const urls = [...new Set([...text.matchAll(URL_RE)].map(m => trimUrl(m[0])))]
  const checked = await Promise.all(urls.map(async url => ({ url, reason: await linkProblem(session, url) })))
  return checked.filter((c): c is BrokenLink => !!c.reason && c.reason !== 'ignore')
}

// Undefined: a working page of this session's preview. 'ignore': a link to somewhere else entirely.
async function linkProblem(session: Session, raw: string): Promise<string | undefined> {
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    return 'ignore'
  }
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname.endsWith('.ddev.site')) {
    return 'only works inside the sandbox: use $KNECHT_PREVIEW_URL or a $KNECHT_URL_* address'
  }
  if (!isOwnPreviewUrl(url)) return 'ignore'
  const ref = parsePreviewHost(url.hostname)!
  if (ref.sessionId !== session.id) return 'belongs to another session'
  if (!sessionPreviewUrl(session)) return 'this session has no preview'
  if (ref.label && !session.previewHosts.some(h => previewLabel(h) === ref.label)) return 'is not a site of this preview'
  // A stopped preview cannot be checked, and a check must not wake it: the agent saw the page.
  if (session.envState !== 'up') return undefined
  return pageProblem(session.id, url)
}

// One request, no redirects followed: the preview runs agent code, which could send Knecht's server anywhere.
async function pageProblem(sessionId: number, url: URL): Promise<string | undefined> {
  const target = new URL(url)
  target.hash = ''
  let res: Response
  try {
    res = await fetch(target, {
      headers: { accept: 'text/html', [PREVIEW_AUTH_HEADER]: previewAuthToken(sessionId) },
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
  }
  catch {
    return 'did not answer'
  }
  await res.body?.cancel()
  const location = res.headers.get('location')
  if (res.status >= 300 && res.status < 400) return location ? `redirects to ${URL.parse(location, target)?.href ?? location}` : `answers ${res.status}`
  if (!res.ok) return `answers ${res.status}`
  if (!/text\/html/i.test(res.headers.get('content-type') ?? '')) return 'is not a page'
  return undefined
}

export function brokenLinksMessage(broken: BrokenLink[]): string {
  return `these links do not lead to a working page: fix or remove them, then run the command again.\n${broken.map(b => `- ${b.url}: ${b.reason}`).join('\n')}`
}

// For text nobody can correct any more: the link goes, the words stay.
// Whole URLs only: a broken URL can be the start of a working one.
export function withoutLinks(text: string, broken: BrokenLink[]): string {
  const urls = new Set(broken.map(b => b.url))
  return text
    .replace(MARKDOWN_LINK_RE, (link, words: string, url: string) => urls.has(trimUrl(url)) ? words : link)
    .replace(URL_RE, (match) => {
      const url = trimUrl(match)
      if (!urls.has(url)) return match
      const u = new URL(url)
      return `\`${u.pathname}${u.search}${u.hash}\`${match.slice(url.length)}`
    })
}
