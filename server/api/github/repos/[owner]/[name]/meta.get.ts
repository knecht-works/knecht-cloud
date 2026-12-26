import { GIT_PROVIDERS } from '#server/git'
import { defineEventHandler, getRouterParam, getQuery, createError } from 'h3'

export default defineEventHandler(async (event) => {
  const owner = getRouterParam(event, 'owner')
  const name = getRouterParam(event, 'name')
  const branch = getQuery(event).branch
  if (!owner || !name) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid repo' })
  }

  return GIT_PROVIDERS.github.projectSetup(
    { repoProvider: 'github', owner, name, fullName: `${owner}/${name}` },
    typeof branch === 'string' && branch ? branch : undefined,
  )
})
