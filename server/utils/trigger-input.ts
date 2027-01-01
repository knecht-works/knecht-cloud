import { createError } from 'h3'
import type { NewTrigger, Trigger } from '#server/db/schema'
import { isValidCron, nextRun } from '#server/utils/cron'
import { getTriggerSource, scheduleTimezone } from '#server/utils/trigger-sources'
import { triggerTakesBranch } from '#shared/utils/trigger-form'

type TriggerInput = Pick<Trigger, 'source' | 'integration' | 'projectIds' | 'branch' | 'active'> & { config: unknown, cron?: string | null }

function refuse(statusMessage: string): never {
  throw createError({ statusCode: 400, statusMessage })
}

/** Checks a trigger as a whole, new or changed, and returns the columns to store. */
export function validTrigger({ source, integration, projectIds, config, branch, active, cron }: TriggerInput) {
  if ((source === 'tracker') !== !!integration) refuse(integration ? `${source} triggers take no integration` : 'Pick the issue tracker')
  const def = getTriggerSource(source, integration)
  if (!def) refuse(`${integration ?? source} triggers are not available`)
  const parsed = def.configSchema.safeParse(config)
  if (!parsed.success) refuse(parsed.error.issues[0]?.message ?? 'Invalid trigger config')
  if (branch && !triggerTakesBranch(source, parsed.data)) refuse('A pull request trigger works on the pull request branch')
  const projectError = def.validateProjects?.(projectIds)
  if (projectError) refuse(projectError)

  const values = { source, integration, projectIds, config: parsed.data, branch, active, cron: null, nextFireAt: null } satisfies Partial<NewTrigger>
  if (source !== 'schedule') return values
  const tz = scheduleTimezone(parsed.data)
  if (!cron || !isValidCron(cron, tz)) refuse('Invalid cron expression')
  return { ...values, cron, nextFireAt: active ? nextRun(cron, new Date(), tz) : null }
}
