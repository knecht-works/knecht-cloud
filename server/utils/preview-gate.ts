import type { H3Event } from 'h3'
import type { Session } from '#server/db/schema'
import type { MemberSummary } from '#server/stores/members'
import { agentCookieName, cookieValue, REDIRECT_COOKIE, shareCookieName } from '#server/utils/cookies'
import { sessionMember } from '#server/utils/member-session'
import { isPreviewAuthToken } from '#server/utils/preview-fetch'
import { guestAllowed } from '#server/utils/preview-share'
import { stripPreviewPrefix } from '#shared/utils/preview-host'
import { createError, getRequestHeader, getRequestURL, sendRedirect, setCookie } from 'h3'

export interface PreviewVisitor {
  member?: MemberSummary
  // Knecht itself: the link checker and the agent's browser.
  internal: boolean
  shareCookie?: string
}

export async function previewVisitor(sessionId: number, cookies = '', token?: string): Promise<PreviewVisitor> {
  return {
    member: await sessionMember(cookies),
    internal: isPreviewAuthToken(token, sessionId) || isPreviewAuthToken(cookieValue(cookies, agentCookieName(sessionId)), sessionId),
    shareCookie: cookieValue(cookies, shareCookieName(sessionId)),
  }
}

// Only for the preview app itself: the IDE and services always require a member.
export function mayOpenApp(env: Session, { member, internal, shareCookie }: PreviewVisitor): boolean {
  return internal || !!member || guestAllowed(env, shareCookie)
}

export const loginRequired = () => createError({ statusCode: 401, statusMessage: 'Login required' })

export function askForLogin(event: H3Event): Promise<void> {
  if (!String(getRequestHeader(event, 'accept') ?? '').includes('text/html')) {
    throw loginRequired()
  }
  const { protocol, host, pathname, search } = getRequestURL(event)
  setCookie(event, REDIRECT_COOKIE, `${protocol}//${host}${pathname}${search}`, {
    domain: process.env.KNECHT_BASE_DOMAIN || undefined,
    path: '/',
    maxAge: 600,
    sameSite: 'lax',
  })
  return sendRedirect(event, `${protocol}//${stripPreviewPrefix(host)}/login`, 302)
}
