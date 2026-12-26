import { z } from 'zod'
import { TRACKER_IDS, TRIGGER_SOURCES } from '#shared/utils/integrations'
import { toSummaries } from '#server/utils/triggers'
import { validTrigger } from '#server/utils/trigger-input'
import { requireWorkflowRow } from '#server/stores/workflows'
import { requireTrigger, updateTrigger } from '#server/stores/triggers'
import { defineEventHandler, readBody, createError } from 'h3'
import { requireIntParam } from '#server/utils/http'

const bodySchema = z.object({
  active: z.boolean().optional(),
  workflowId: z.number().int().optional(),
  source: z.enum(TRIGGER_SOURCES).optional(),
  integration: z.enum(TRACKER_IDS).nullable().optional(),
  projectIds: z.array(z.number().int()).optional(),
  cron: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  branch: z.string().trim().min(1).nullable().optional(),
})

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)

  const result = bodySchema.safeParse(await readBody(event))
  if (!result.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid trigger update' })
  }
  const data = result.data

  const row = requireTrigger(id)

  // Pausing works for a trigger that is no longer valid too, for example after its project was unlinked.
  if (data.active === false && Object.keys(data).length === 1) {
    return toSummaries([updateTrigger(id, { updatedAt: new Date(), active: false, nextFireAt: null })!])[0]
  }

  if (data.workflowId !== undefined) requireWorkflowRow(data.workflowId)

  const source = data.source ?? row.source
  const integration = data.integration !== undefined ? data.integration : data.source === undefined ? row.integration : null
  const sameSource = source === row.source && integration === row.integration
  const updated = updateTrigger(id, {
    updatedAt: new Date(),
    workflowId: data.workflowId ?? row.workflowId,
    ...validTrigger({
      source,
      integration,
      projectIds: data.projectIds ?? row.projectIds,
      // A switched source starts from an empty config: the old one belongs to another schema.
      config: data.config ?? (sameSource ? row.config : {}),
      branch: data.branch !== undefined ? data.branch : row.branch,
      active: data.active ?? row.active,
      cron: data.cron ?? row.cron,
    }),
  })!
  return toSummaries([updated])[0]
})
