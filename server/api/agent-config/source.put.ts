import { z } from 'zod'
import { defineEventHandler, readBody } from 'h3'
import { agentConfigView, httpAgentConfig, switchToGithubConfig, switchToKnechtConfig } from '#server/utils/agent-config'
import { requireOwner } from '#server/utils/owner'
import { zodBadRequest } from '#server/utils/http'

const bodySchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('knecht') }),
  z.object({
    source: z.literal('github'),
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    branch: z.string().trim().min(1).max(255),
    dir: z.string().trim().max(255).transform(d => d.replace(/^\.(?=\/|$)/, '').replace(/^\/+|\/+$/g, ''))
      .refine(d => !d || d.split('/').every(p => p && p !== '.' && p !== '..'), 'Not a valid folder'),
  }),
])

// Switching to GitHub only sticks once the first sync worked, so a typo never empties the config.
export default defineEventHandler(async (event) => {
  await requireOwner(event)
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) zodBadRequest(result.error, 'Invalid source')
  const body = result.data
  if (body.source === 'knecht') switchToKnechtConfig()
  else await httpAgentConfig(() => switchToGithubConfig(body))
  return agentConfigView()
})
