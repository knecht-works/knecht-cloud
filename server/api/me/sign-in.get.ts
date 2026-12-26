import { listIdentities } from '#server/stores/members'
import { isGithubAppConfigured } from '#server/utils/github-credentials'
import { requireMember } from '#server/utils/member-session'
import { defineEventHandler } from 'h3'

export default defineEventHandler(async (event) => {
  const member = await requireMember(event)
  const github = listIdentities(member.id).find(i => i.provider === 'github' && i.verified)
  return {
    password: !!member.passwordHash,
    github: { available: isGithubAppConfigured(), username: github?.username ?? null },
  }
})
