import { defineEventHandler } from 'h3'
import { AGENT_CONFIG_LIMITS } from '#shared/utils/agent-config'
import { agentConfigView, httpAgentConfig, replaceAgentConfig } from '#server/utils/agent-config'
import { readBoundedFormData } from '#server/utils/http'
import { requireOwner } from '#server/utils/owner'

const MAX_IMPORT_BYTES = AGENT_CONFIG_LIMITS.totalBytes + 1024 * 1024

// One part per file, named by its path in the config; the browser already left out what Knecht does not take.
export default defineEventHandler(async (event) => {
  await requireOwner(event)
  const form = await readBoundedFormData(
    event,
    MAX_IMPORT_BYTES,
    `The config has more than ${AGENT_CONFIG_LIMITS.totalBytes / 1024 / 1024} MB of files`,
  )
  const files: [string, Buffer][] = []
  for (const [name, value] of form) {
    if (name) files.push([name, typeof value === 'string' ? Buffer.from(value) : Buffer.from(await value.arrayBuffer())])
  }
  await httpAgentConfig(() => replaceAgentConfig(files))
  return agentConfigView()
})
