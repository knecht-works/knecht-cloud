import { defineEventHandler } from 'h3'
import { agentConfigView, httpAgentConfig, syncAgentConfig } from '#server/utils/agent-config'
import { requireOwner } from '#server/utils/owner'

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  await httpAgentConfig(syncAgentConfig)
  return agentConfigView()
})
