import { z } from 'zod'
import type { Trigger } from '#server/db/schema'
import type { TrackerId, TriggerSource } from '#shared/utils/integrations'
import { triggerEventLabel, triggerSummary, type StoredTriggerConfig, type TriggerFormDef, type TriggerSegment } from '#shared/utils/trigger-form'
import { INTEGRATIONS, type Integration } from '#server/integrations'
import { gitTriggerForm } from '#server/integrations/git-trigger-form'
import { securityTriggerForm } from '#server/utils/security-trigger-form'
import { triggerConfigSchema } from '#server/integrations/trigger-config'
import { isValidTimeZone } from '#server/utils/cron'
import { projectLinks } from '#server/stores/project-links'
import { getProject } from '#server/stores/projects'

// `event` is the one-line label; `on`, `conditions` and `scope` are its parts, set off for display.
export interface TriggerSourceDescription {
  event: string
  kind: string
  on: TriggerSegment[]
  conditions: TriggerSegment[][]
  scope?: TriggerSegment[]
}

export interface TriggerSourceDef {
  source: TriggerSource
  integration: TrackerId | null
  configSchema: z.ZodType<StoredTriggerConfig>
  // Set for the sources whose config is a TriggerConfig.
  form?: TriggerFormDef
  validateProjects?(projectIds: number[]): string | null
}

function relFuture(date: Date): string {
  const mins = Math.round((date.getTime() - Date.now()) / 60_000)
  if (mins <= 0) return 'now'
  if (mins < 60) return `in ${mins}m`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `in ${hours}h`
  return `in ${Math.round(hours / 24)}d`
}

export function scheduleTimezone(config: StoredTriggerConfig): string | null {
  return 'timezone' in config && typeof config.timezone === 'string' && config.timezone ? config.timezone : null
}

// The schedule keeps its own `cron` and `nextFireAt` columns: the scheduler queries them.
const schedule: TriggerSourceDef = {
  source: 'schedule',
  integration: null,
  configSchema: z.object({
    timezone: z.string().min(1).refine(isValidTimeZone, 'Invalid timezone').optional(),
  }),
}

const manual: TriggerSourceDef = {
  source: 'manual',
  integration: null,
  configSchema: z.object({}),
}

function validateLinkedProjects(integration: Integration, projectIds: number[]): string | null {
  const link = integration.link
  if (!link) return null
  if (projectIds.length === 0) return `A ${integration.name} trigger needs at least one project`
  for (const id of projectIds) {
    const project = getProject(id)
    if (!project) return 'Unknown project'
    if (!projectLinks(project.id)[integration.id]) return `Link ${project.fullName} to a ${link.label} first (project settings)`
  }
  return null
}

function formSource(source: TriggerSource, integration: TrackerId | null, form: TriggerFormDef): Omit<TriggerSourceDef, 'validateProjects'> {
  return {
    source,
    integration,
    configSchema: triggerConfigSchema(form),
    form,
  }
}

const git: TriggerSourceDef = {
  ...formSource('git', null, gitTriggerForm),
  validateProjects: ids => (ids.every(id => getProject(id)) ? null : 'Unknown project'),
}

const security: TriggerSourceDef = {
  ...formSource('security', null, securityTriggerForm),
  validateProjects: ids => (!ids.length ? 'A security trigger needs at least one project' : ids.every(id => getProject(id)) ? null : 'Unknown project'),
}

export const TRIGGER_SOURCE_DEFS: readonly TriggerSourceDef[] = [
  schedule,
  manual,
  git,
  security,
  ...INTEGRATIONS.flatMap((i): TriggerSourceDef[] => (i.trigger
    ? [{
        ...formSource('tracker', i.id as TrackerId, i.trigger.form),
        validateProjects: ids => validateLinkedProjects(i, ids),
      }]
    : [])),
]

export function getTriggerSource(source: string, integration: string | null = null): TriggerSourceDef | undefined {
  return TRIGGER_SOURCE_DEFS.find(def => def.source === source && def.integration === integration)
}

// undefined: the trigger's integration is gone, so nothing knows its form.
export function describeTrigger(t: Trigger): TriggerSourceDescription | undefined {
  if (t.source === 'manual') return { kind: '', on: [{ kind: 'text', text: 'Run on demand' }], conditions: [], event: 'Run on demand' }
  if (t.source === 'schedule') {
    const event = !t.active || !t.nextFireAt ? 'Paused' : `Next run ${relFuture(t.nextFireAt)}`
    return { kind: '', on: [{ kind: 'text', text: event }], conditions: [], event }
  }
  const form = getTriggerSource(t.source, t.integration)?.form
  if (!form) return undefined
  const { event, ...description } = triggerSummary(form, t.config)
  return { ...description, on: event, event: triggerEventLabel({ ...description, event }) }
}
