import { randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'
import { withQuery } from 'ufo'
import { safeRedirectPath } from '#shared/utils/account'
import { dashboardOrigin } from '#server/utils/origin'
import { REDIRECT_COOKIE } from '#server/utils/cookies'
import { githubAppCredentials } from '#server/utils/github-credentials'
import { consumeInvite } from '#server/stores/invites'
import { rememberLoginMethod } from '#server/utils/last-login'
import { addMember, getMember, linkIdentity, loginWithIdentity } from '#server/stores/members'
import { sessionMember, startMemberSession } from '#server/utils/member-session'
import { defineEventHandler, sendRedirect, getRequestURL, getQuery, getCookie, getRequestHeader, deleteCookie } from 'h3'
import { popFlowCookie, setFlowCookie } from '#server/utils/flow-cookie'

// Hand-rolled OAuth: the client id and secret live in the DB (setup flow), not in static config.
export default defineEventHandler(async (event) => {
  const creds = githubAppCredentials()
  if (!creds?.clientId || !creds.clientSecret) {
    return sendRedirect(event, '/setup')
  }

  const redirectUri = `${dashboardOrigin() || getRequestURL(event).origin}/auth/github`
  const query = getQuery(event)

  if (!query.code) {
    const state = randomBytes(16).toString('hex')
    setFlowCookie(event, 'oauth-state', state)
    if (query.link) setFlowCookie(event, 'link', 'link')
    if (typeof query.invite === 'string') setFlowCookie(event, 'invite', query.invite)
    const target = safeRedirectPath(query.redirect)
    if (target) setFlowCookie(event, 'redirect', target)
    return sendRedirect(event, withQuery('https://github.com/login/oauth/authorize', {
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      scope: 'read:user',
      state,
    }))
  }

  const expected = popFlowCookie(event, 'oauth-state')
  const inviteToken = popFlowCookie(event, 'invite')
  const mode = popFlowCookie(event, 'link')
  const target = safeRedirectPath(popFlowCookie(event, 'redirect'))
  if (!expected || query.state !== expected) {
    console.error('GitHub OAuth error: state mismatch')
    return sendRedirect(event, '/login?error=oauth')
  }

  try {
    const tokens = await $fetch<{ access_token?: string, error?: string }>(
      'https://github.com/login/oauth/access_token',
      {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: {
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          code: query.code,
          redirect_uri: redirectUri,
        },
      },
    )
    if (!tokens.access_token) throw new Error(tokens.error || 'no access_token')

    const user = await $fetch<{ id: number, login: string, name: string | null, avatar_url: string }>(
      'https://api.github.com/user',
      { headers: { 'Authorization': `Bearer ${tokens.access_token}`, 'User-Agent': 'knecht' } },
    )

    const account = { subject: String(user.id), username: user.login }
    const profile = { name: user.name, avatarUrl: user.avatar_url }

    if (mode === 'link') {
      const current = await sessionMember(getRequestHeader(event, 'cookie'))
      if (!current) return sendRedirect(event, '/login')
      return sendRedirect(event, `/settings?github=${linkIdentity(current.id, 'github', account)}`)
    }
    let member = loginWithIdentity('github', account, profile)
    if (!member && inviteToken) {
      if (getMember(user.login)) return sendRedirect(event, `/join/${encodeURIComponent(inviteToken)}?error=username`)
      const invite = consumeInvite(inviteToken)
      if (!invite) return sendRedirect(event, `/join/${encodeURIComponent(inviteToken)}`)
      addMember({ login: user.login, invitedBy: invite.createdBy, identity: { provider: 'github', username: user.login } })
      member = loginWithIdentity('github', account, profile)
    }
    if (!member) {
      console.warn(`Login denied for @${user.login}: not a member of this instance.`)
      return sendRedirect(event, '/login?error=forbidden')
    }

    await startMemberSession(event, member)
    rememberLoginMethod(event, 'github')
    const previewTarget = popRedirect(event)
    return sendRedirect(event, target ?? previewTarget)
  }
  catch (error) {
    console.error('GitHub OAuth error:', error)
    return sendRedirect(event, '/login?error=oauth')
  }
})

// Only our own base domain is honored (no open redirect).
function popRedirect(event: H3Event): string {
  const raw = getCookie(event, REDIRECT_COOKIE)
  const domain = process.env.KNECHT_BASE_DOMAIN || undefined
  deleteCookie(event, REDIRECT_COOKIE, { domain, path: '/' })
  if (!raw) return '/'
  try {
    const { hostname } = new URL(raw)
    const base = process.env.KNECHT_BASE_DOMAIN
    if (base && (hostname === base || hostname.endsWith(`.${base}`))) return raw
  }
  catch {
    // Malformed stored URL: fall through to the dashboard.
  }
  return '/'
}
