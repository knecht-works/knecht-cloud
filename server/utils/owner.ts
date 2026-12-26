import type { H3Event } from 'h3'
import type { MemberSummary } from '#server/stores/members'
import { requireMember } from '#server/utils/member-session'
import { createError } from 'h3'

export async function isOwner(event: H3Event): Promise<boolean> {
  return (await requireMember(event)).isOwner
}

export async function requireOwner(event: H3Event): Promise<MemberSummary> {
  const member = await requireMember(event)
  if (!member.isOwner) {
    throw createError({ statusCode: 403, statusMessage: 'Only an owner can do this.' })
  }
  return member
}
