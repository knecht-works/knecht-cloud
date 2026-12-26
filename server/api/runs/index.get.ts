import { listRunViews } from '#server/stores/runs'
import { defineEventHandler, getQuery } from 'h3'

const LIST_LIMIT = 200

export default defineEventHandler((event) => {
  const projectId = Number(getQuery(event).projectId)
  return listRunViews(Number.isInteger(projectId) ? projectId : undefined, LIST_LIMIT)
    .map(({ steps: _steps, ...run }) => run)
})
