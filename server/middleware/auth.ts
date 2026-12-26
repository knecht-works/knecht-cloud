import { INTEGRATIONS } from '#server/integrations'
import { requireMember, sessionMember } from '#server/utils/member-session'
import { defineEventHandler, getRequestHeader, createError } from 'h3'
import { isPreviewHost } from '#shared/utils/preview-host'
import { isForeignOrigin } from '#server/utils/origin'

export default defineEventHandler(async (event) => {
  // The router matches the percent-decoded path, so the gate must classify that
  // one: the raw URL lets /%61pi/... skip the gate and still reach /api handlers.
  const pathname = event.path.split('?')[0] ?? '/'

  const host = (event.node.req.headers.host ?? '').split(':')[0] ?? ''
  if (isPreviewHost(host)) return

  if (!pathname.startsWith('/api/')) return

  if (!['GET', 'HEAD', 'OPTIONS'].includes(event.method) && isForeignOrigin(getRequestHeader(event, 'origin'), event.node.req.headers.host ?? '')) {
    throw createError({ statusCode: 403, statusMessage: 'Cross-origin request refused' })
  }

  if (pathname.startsWith('/api/_auth/')) {
    // The app takes this answer for who is logged in, so a login that no longer counts must not show up in it.
    if (event.method === 'GET' && !await sessionMember(getRequestHeader(event, 'cookie'))) return {}
    return
  }

  if (pathname.startsWith('/api/_setup/')) return

  if (INTEGRATIONS.some(i => pathname === `/api/${i.id}/webhook`)) return

  // Re-checked per request so removing a member or changing the password revokes access immediately.
  await requireMember(event)
})
