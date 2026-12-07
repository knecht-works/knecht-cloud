import { z } from 'zod'
import { TRACKER_IDS, TRIGGER_SOURCES } from '#shared/utils/integrations'
import { isValidCron, nextRun } from '#server/utils/cron'
import { toSummaries, triggerTakesBranch } from '#server/utils/triggers'
import { getTriggerSource, scheduleTimezone } from '#server/utils/trigger-sources'
import type { NewTrigger } from '#server/db/schema'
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

  const patch: Partial<NewTrigger> = { updatedAt: new Date() }
  if (data.workflowId !== undefined) {
    requireWorkflowRow(data.workflowId)
    patch.workflowId = data.workflowId
  }
  if (data.projectIds !== undefined) patch.projectIds = data.projectIds
  if (data.active !== undefined) patch.active = data.active

  const nextSource = data.source ?? row.source
  const nextIntegration = data.integration !== undefined ? data.integration : data.source === undefined ? row.integration : null
  if ((nextSource === 'tracker') !== !!nextIntegration) {
    throw createError({ statusCode: 400, statusMessage: nextIntegration ? `${nextSource} triggers take no integration` : 'Pick the issue tracker' })
  }
  patch.source = nextSource
  patch.integration = nextIntegration
  const def = getTriggerSource(nextSource, nextIntegration)
  if (!def) {
    throw createError({ statusCode: 400, statusMessage: `${nextIntegration ?? nextSource} triggers are not available` })
  }

  // A switched source starts from an empty config: the old one belongs to another schema.
  const unchanged = nextSource === row.source && nextIntegration === row.integration
  const config = def.configSchema.safeParse(data.config ?? (unchanged ? row.config : {}))
  if (!config.success) {
    throw createError({ statusCode: 400, statusMessage: config.error.issues[0]?.message ?? 'Invalid trigger config' })
  }
  patch.config = config.data

  const branch = data.branch !== undefined ? data.branch : row.branch
  if (branch && !triggerTakesBranch(nextSource, config.data)) {
    throw createError({ statusCode: 400, statusMessage: 'A pull request trigger works on the pull request branch' })
  }
  patch.branch = branch

  const projectError = def.validateProjects?.(patch.projectIds ?? row.projectIds)
  if (projectError) {
    throw createError({ statusCode: 400, statusMessage: projectError })
  }

  if (nextSource === 'schedule') {
    const cron = data.cron ?? row.cron
    const tz = scheduleTimezone(config.data)
    if (!cron || !isValidCron(cron, tz)) {
      throw createError({ statusCode: 400, statusMessage: 'Invalid cron expression' })
    }
    patch.cron = cron
    const active = patch.active ?? row.active
    patch.nextFireAt = active ? nextRun(cron, new Date(), tz) : null
  }
  else {
    patch.cron = null
    patch.nextFireAt = null
  }

  const updated = updateTrigger(id, patch)!
  return toSummaries([updated])[0]
})
