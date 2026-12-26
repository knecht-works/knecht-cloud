import { setAvatarImage } from '#server/stores/members'
import { requireMember, updateMemberSession } from '#server/utils/member-session'
import { defineEventHandler } from 'h3'

export default defineEventHandler(async (event) => {
  const member = await requireMember(event)
  await updateMemberSession(event, setAvatarImage(member.id, null))
  return { ok: true }
})
