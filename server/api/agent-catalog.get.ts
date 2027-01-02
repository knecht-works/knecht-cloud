import { defineEventHandler } from 'h3'
import { globalAgentCatalog } from '#server/utils/agent-catalog'

export default defineEventHandler(() => globalAgentCatalog())
