import { defineEventHandler } from 'h3'
import { agentConfigView, httpAgentConfig, syncAgentConfig } from '#server/utils/agent-config'

export default defineEventHandler(async () => {
  await httpAgentConfig(syncAgentConfig)
  return agentConfigView()
})
