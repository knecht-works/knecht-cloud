import { REPO_PROVIDERS, type RepoProvider } from '#shared/utils/integrations'
import { unlinkIdentity } from '#server/stores/members'
import { requireMember } from '#server/utils/member-session'
import { defineEventHandler, getRouterParam, createError } from 'h3'

export default defineEventHandler(async (event) => {
  const member = await requireMember(event)
  const provider = getRouterParam(event, 'provider') as RepoProvider
  if (!REPO_PROVIDERS.includes(provider)) {
    throw createError({ statusCode: 404, statusMessage: 'Unknown provider.' })
  }
  if (!unlinkIdentity(member.id, provider)) {
    throw createError({ statusCode: 409, statusMessage: 'This is your only way to sign in, so it can’t be disconnected.' })
  }
  return { ok: true }
})
