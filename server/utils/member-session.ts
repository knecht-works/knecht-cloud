import { createError, getRequestHeader, type H3Event } from 'h3'
import { getMemberById, type MemberSummary } from '#server/stores/members'
import { getUserSession, replaceUserSession } from '#imports'

const sessionUser = (member: MemberSummary) => ({ id: member.id, login: member.login, name: member.name, avatarUrl: member.avatarUrl })

export function startMemberSession(event: H3Event, member: MemberSummary) {
  return replaceUserSession(event, { user: sessionUser(member), sessionVersion: member.sessionVersion })
}

export function updateMemberSession(event: H3Event, member: MemberSummary) {
  return replaceUserSession(event, { user: sessionUser(member), sessionVersion: member.sessionVersion })
}

// Undefined once the member is removed or has changed their password since this session started.
// Takes the header, not the event, because a websocket upgrade has none.
export async function sessionMember(cookies: string | null | undefined): Promise<MemberSummary | undefined> {
  const session = await getUserSession({ headers: new Headers({ cookie: cookies ?? '' }), context: {} })
    // Without an event h3 throws when the cookie holds no session.
    .catch(() => undefined)
  const member = getMemberById(session?.user?.id)
  return member && member.sessionVersion === (session?.sessionVersion ?? 0) ? member : undefined
}

export async function requireMember(event: H3Event): Promise<MemberSummary> {
  const member = await sessionMember(getRequestHeader(event, 'cookie'))
  if (!member) throw createError({ statusCode: 401, statusMessage: 'Login required' })
  return member
}
