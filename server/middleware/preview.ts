import type { H3Event } from 'h3'
import { defineEventHandler, removeResponseHeader, getCookie, getRequestHeader } from 'h3'
import { parsePreviewHost } from '#shared/utils/preview-host'
import { getUserSession } from '#imports'
import { shareCookieName } from '#server/utils/preview-share'
import { agentCookieName, isPreviewAuthToken, PREVIEW_AUTH_HEADER } from '#server/utils/preview-fetch'
import { isWakePoll, withoutKnechtCookies, proxyRunPreview } from '#server/utils/preview-proxy'
import { isIdeLabel, proxyRunIde, proxyRunService } from '#server/utils/ide-proxy'
import { findSessionService } from '#server/utils/session-services'

export default defineEventHandler(async (event) => {
  const host = (event.node.req.headers.host ?? '').split(':')[0] ?? ''
  const ref = parsePreviewHost(host)
  if (!ref) return

  // Everything behind a preview host is project code or a tool: read the
  // session once (h3 keeps it on the event), then no proxy can forward it.
  // Restored afterwards: Nuxt renders an error page with these same headers.
  await getUserSession(event)
  removeResponseHeader(event, 'set-cookie')
  const { headers } = event.node.req
  const shareCookie = getCookie(event, shareCookieName(ref.sessionId))
  // Read, then dropped: no proxy may hand the token to session code.
  const internal = isPreviewAuthToken(getRequestHeader(event, PREVIEW_AUTH_HEADER), ref.sessionId)
    || isPreviewAuthToken(getCookie(event, agentCookieName(ref.sessionId)), ref.sessionId)
  delete headers['x-knecht-preview-auth']
  const original = headers.cookie
  const cookie = withoutKnechtCookies(original)
  if (cookie) headers.cookie = cookie
  else delete headers.cookie
  try {
    await dispatch(event, ref, internal, shareCookie)
  }
  finally {
    if (original === undefined) delete headers.cookie
    else headers.cookie = original
  }
})

async function dispatch(event: H3Event, ref: { sessionId: number, label?: string }, internal: boolean, shareCookie: string | undefined): Promise<void> {
  if (isIdeLabel(ref.label)) return proxyRunIde(event, ref.sessionId)
  // The waiting page of a service host polls the wake, not the service that has just come up.
  const service = ref.label && !isWakePoll(event) ? await findSessionService(ref.sessionId, ref.label) : undefined
  if (service) return proxyRunService(event, ref.sessionId, service)
  await proxyRunPreview(event, ref.sessionId, ref.label, internal, shareCookie)
}
