// The cookies a browser also sends to the preview hosts. Every other one of Knecht stays on the dashboard's host.
export const SESSION_COOKIE = 'nuxt-session'
export const REDIRECT_COOKIE = 'knecht-redirect'
const SHARE_PREFIX = 'knecht-share-'
const AGENT_PREFIX = 'knecht-agent-'
const SHARED_COOKIE = new RegExp(`^(?:${SESSION_COOKIE}|${REDIRECT_COOKIE}|(?:${SHARE_PREFIX}|${AGENT_PREFIX})\\d+)=`)

export const shareCookieName = (sessionId: number) => `${SHARE_PREFIX}${sessionId}`
export const agentCookieName = (sessionId: number) => `${AGENT_PREFIX}${sessionId}`

export function withoutKnechtCookies(header: string | undefined): string | undefined {
  return header?.split(';').map(c => c.trim()).filter(c => c && !SHARED_COOKIE.test(c)).join('; ') || undefined
}

export function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === name) return value.join('=')
  }
  return undefined
}
