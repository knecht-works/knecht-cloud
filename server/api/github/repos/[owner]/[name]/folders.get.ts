import { createError, defineEventHandler, getQuery, getRouterParam } from 'h3'
import { listRepoFolders } from '#server/utils/github-app'

export default defineEventHandler(async (event) => {
  const owner = getRouterParam(event, 'owner')
  const name = getRouterParam(event, 'name')
  const rawBranch = getQuery(event).branch
  const branch = typeof rawBranch === 'string' ? rawBranch.trim() : ''
  if (!owner || !name || !branch) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid repo or branch' })
  }
  return listRepoFolders(owner, name, branch)
})
