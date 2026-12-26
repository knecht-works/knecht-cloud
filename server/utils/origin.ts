import { previewHostname } from '#shared/utils/preview-host'
import { createError, getRequestHeader, type H3Event } from 'h3'

export function dashboardOrigin(): string {
  const url = process.env.KNECHT_BASE_URL
  if (url) return url.replace(/\/+$/, '')
  const domain = process.env.KNECHT_BASE_DOMAIN
  return domain ? `https://${domain}` : ''
}

// The previews are the same site as the dashboard, so SameSite cookies do not
// stop them: cookie-authenticated requests check the Origin browsers send.
export function isForeignOrigin(origin: string | null | undefined, host: string): boolean {
  if (!origin) return false
  try {
    return new URL(origin).host !== host
  }
  catch {
    return true
  }
}

export function refuseForeignWrite(event: H3Event): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(event.method)) return
  // A tool that hides its referrer, like Mailpit, sends its own forms with the origin "null". Pages cannot set this header.
  if (getRequestHeader(event, 'sec-fetch-site') === 'same-origin') return
  if (isForeignOrigin(getRequestHeader(event, 'origin'), getRequestHeader(event, 'host') ?? '')) {
    throw createError({ statusCode: 403, statusMessage: 'Cross-origin request refused' })
  }
}

export function previewOrigin(sessionId: number, label?: string): string | null {
  const origin = dashboardOrigin()
  if (!origin) return null
  const url = new URL(origin)
  return `${url.protocol}//${previewHostname(sessionId, url.host, label)}`
}
