import { z } from 'zod'
import { defineEventHandler, readBody } from 'h3'
import { agentConfigView, httpAgentConfig, putAgentConfigFile } from '#server/utils/agent-config'
import { requireOwner } from '#server/utils/owner'
import { zodBadRequest } from '#server/utils/http'

const bodySchema = z.object({
  path: z.string().min(1).max(500),
  content: z.string(),
})

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) zodBadRequest(result.error, 'Invalid file')
  const { path, content } = result.data
  await httpAgentConfig(() => putAgentConfigFile(path, content))
  return agentConfigView()
})
