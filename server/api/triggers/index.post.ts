import { z } from 'zod'
import { TRACKER_IDS, TRIGGER_SOURCES } from '#shared/utils/integrations'
import { toSummaries } from '#server/utils/triggers'
import { validTrigger } from '#server/utils/trigger-input'
import { requireWorkflowRow } from '#server/stores/workflows'
import { createTrigger } from '#server/stores/triggers'
import { defineEventHandler, readBody, createError } from 'h3'

const bodySchema = z.object({
  source: z.enum(TRIGGER_SOURCES),
  integration: z.enum(TRACKER_IDS).optional(),
  workflowId: z.number().int(),
  projectIds: z.array(z.number().int()).default([]),
  cron: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  branch: z.string().trim().min(1).nullable().default(null),
})

export default defineEventHandler(async (event) => {
  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) {
    throw createError({ statusCode: 400, statusMessage: result.error.issues[0]?.message ?? 'Invalid trigger' })
  }
  const data = result.data

  requireWorkflowRow(data.workflowId)

  const row = createTrigger({
    workflowId: data.workflowId,
    ...validTrigger({ ...data, integration: data.integration ?? null, active: true }),
  })

  return toSummaries([row])[0]
})
