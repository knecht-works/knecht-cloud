import { createError, defineEventHandler } from 'h3'
import { checkMcpServer, mcpHeaders, mcpServerUrl } from '#server/utils/mcp'
import { requireMcpServer } from '#server/utils/mcp-admin'
import { requireIntParam } from '#server/utils/http'
import { requireOwner } from '#server/utils/owner'

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  const row = requireMcpServer(requireIntParam(event))
  try {
    return { tools: await checkMcpServer(row, mcpServerUrl(row), await mcpHeaders(row)) }
  }
  catch (e) {
    throw createError({ statusCode: 502, statusMessage: `Could not reach ${row.name}: ${(e as Error).message}` })
  }
})
