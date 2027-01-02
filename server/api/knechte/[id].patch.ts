import { defineEventHandler, readBody } from 'h3'
import { requireKnecht } from '#server/stores/knechte'
import { httpAgentConfig } from '#server/utils/agent-config'
import { requireIntParam } from '#server/utils/http'
import { patchKnecht } from '#server/utils/knecht-uses'
import { parseKnechtPatch } from '#server/utils/knechte'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const { id } = requireKnecht(requireIntParam(event))
  const { updateCalls, ...values } = parseKnechtPatch(body, id)
  return httpAgentConfig(() => patchKnecht(id, values, { updateCalls }))
})
