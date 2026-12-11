import { defineEventHandler } from 'h3'
import { requireSession } from '#server/stores/sessions'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const id = requireIntParam(event)
  requireSession(id)
  return sessionAgentCatalog(id)
})
