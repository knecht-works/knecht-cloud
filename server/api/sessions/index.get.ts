import { listSessionViews } from '#server/utils/session-view'
import { defineEventHandler, getQuery } from 'h3'

const LIST_LIMIT = 200

export default defineEventHandler((event) => {
  const projectId = Number(getQuery(event).projectId)
  return listSessionViews(Number.isInteger(projectId) ? projectId : undefined, LIST_LIMIT)
})
