import type { H3Event } from 'h3'
import { getMemberById, type MemberSummary } from '#server/stores/members'
import { requireUserSession } from '#imports'
import { createError } from 'h3'

export async function isOwner(event: H3Event): Promise<boolean> {
  const { user } = await requireUserSession(event)
  return !!getMemberById(user.id)?.isOwner
}

export async function requireOwner(event: H3Event): Promise<MemberSummary> {
  const { user } = await requireUserSession(event)
  const member = getMemberById(user.id)
  if (!member?.isOwner) {
    throw createError({ statusCode: 403, statusMessage: 'Only an owner can do this.' })
  }
  return member
}
