import type { H3Event } from 'h3'
import { defineEventHandler, getRequestHeader, removeResponseHeader } from 'h3'
import { parsePreviewHost } from '#shared/utils/preview-host'
import { withoutKnechtCookies } from '#server/utils/cookies'
import { PREVIEW_AUTH_HEADER } from '#server/utils/preview-fetch'
import { previewVisitor, type PreviewVisitor } from '#server/utils/preview-gate'
import { isWakePoll, proxyRunPreview } from '#server/utils/preview-proxy'
import { isIdeLabel, proxyRunIde, proxyRunService } from '#server/utils/ide-proxy'
import { findSessionService } from '#server/utils/session-services'

export default defineEventHandler(async (event) => {
  const host = (event.node.req.headers.host ?? '').split(':')[0] ?? ''
  const ref = parsePreviewHost(host)
  if (!ref) return

  // nuxt-auth-utils starts a session on every request without one, like an anonymous font request.
  // Its cookie is valid on the whole domain and would log the member out of the dashboard.
  removeResponseHeader(event, 'set-cookie')

  // Everything behind a preview host is project code or a tool: what proves
  // who is visiting is read once, then dropped, so no proxy can forward it.
  // Restored afterwards: Nuxt renders an error page with these same headers.
  const { headers } = event.node.req
  const visitor = await previewVisitor(ref.sessionId, headers.cookie, getRequestHeader(event, PREVIEW_AUTH_HEADER))
  Reflect.deleteProperty(headers, PREVIEW_AUTH_HEADER)
  const original = headers.cookie
  const cookie = withoutKnechtCookies(original)
  if (cookie) headers.cookie = cookie
  else delete headers.cookie
  try {
    await dispatch(event, ref, visitor)
  }
  finally {
    if (original === undefined) delete headers.cookie
    else headers.cookie = original
  }
})

async function dispatch(event: H3Event, ref: { sessionId: number, label?: string }, visitor: PreviewVisitor): Promise<void> {
  if (isIdeLabel(ref.label)) return proxyRunIde(event, ref.sessionId, visitor)
  // The waiting page of a service host polls the wake, not the service that has just come up.
  const service = ref.label && !isWakePoll(event) ? await findSessionService(ref.sessionId, ref.label) : undefined
  if (service) return proxyRunService(event, ref.sessionId, visitor, service)
  await proxyRunPreview(event, ref.sessionId, visitor, ref.label)
}
