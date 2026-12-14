import type { H3Event } from 'h3'
import type { UserSession } from '#auth-utils'
import { getMemberById, type MemberSummary } from '#server/stores/members'
import { replaceUserSession } from '#imports'

const sessionUser = (member: MemberSummary) => ({ id: member.id, login: member.login, name: member.name, avatarUrl: member.avatarUrl })

export function startMemberSession(event: H3Event, member: MemberSummary) {
  return replaceUserSession(event, { user: sessionUser(member), sessionVersion: member.sessionVersion })
}

export function updateMemberSession(event: H3Event, member: MemberSummary) {
  return replaceUserSession(event, { user: sessionUser(member), sessionVersion: member.sessionVersion })
}

// Undefined once the member is removed or has changed their password since this session started.
export function sessionMember(session: UserSession): MemberSummary | undefined {
  const member = getMemberById(session.user?.id)
  return member && member.sessionVersion === (session.sessionVersion ?? 0) ? member : undefined
}
