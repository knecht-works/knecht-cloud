import { defineEventHandler, readMultipartFormData } from 'h3'
import { agentConfigView, httpAgentConfig, replaceAgentConfig } from '#server/utils/agent-config'
import { requireOwner } from '#server/utils/owner'

// One part per file, named by its path in the config; the browser already left out what Knecht does not take.
export default defineEventHandler(async (event) => {
  await requireOwner(event)
  const files: [string, Buffer][] = []
  for (const part of (await readMultipartFormData(event)) ?? []) {
    if (part.name) files.push([part.name, part.data])
  }
  await httpAgentConfig(() => replaceAgentConfig(files))
  return agentConfigView()
})
