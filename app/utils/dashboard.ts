import type { Step } from '#shared/utils/workflow'
import { INTEGRATION_IDS, type IntegrationId, type ObjectKind } from '#shared/utils/integrations'
import { FRAMEWORKS } from '#shared/utils/frameworks'
import { INTEGRATION_UI, integrationUi, type SessionObjectMeta } from '~/utils/integrations'
import type { Severity } from '@knecht-works/bote'

export type RunStatus = 'queued' | 'running' | 'success' | 'failed' | 'cancelled'

type DotColor = 'primary' | 'orange' | 'amber' | 'neutral' | 'error'

export const DOT_COLOR_VAR = {
  primary: 'var(--primary)',
  success: 'var(--chart-green)',
  orange: 'var(--chart-orange)',
  amber: 'var(--chart-amber)',
  violet: 'var(--chart-amber)',
  warning: 'var(--chart-amber)',
  error: 'var(--chart-red)',
  neutral: 'var(--chart-neutral)',
}

export interface RunStatusMeta {
  dot: DotColor
  text: string
  label: string
}

export const RUN_STATUS_META: Record<RunStatus, RunStatusMeta> = {
  success: { dot: 'primary', text: 'var(--text-primary)', label: 'Succeeded' },
  running: { dot: 'orange', text: 'var(--status-orange)', label: 'Running' },
  queued: { dot: 'neutral', text: 'var(--text-dimmed)', label: 'Queued' },
  failed: { dot: 'error', text: 'var(--status-error)', label: 'Failed' },
  cancelled: { dot: 'neutral', text: 'var(--text-dimmed)', label: 'Cancelled' },
}

export const SETUP_OPEN_META: RunStatusMeta = { dot: 'amber', text: 'var(--status-amber)', label: 'Setup open' }
export const NEEDS_ANSWER_META: RunStatusMeta = { dot: 'amber', text: 'var(--status-amber)', label: 'Needs answer' }

export const URL_MODES = [
  {
    value: 'env',
    label: 'From env',
    description: 'The site builds every URL from its env variables. Previews are fastest and most accurate.',
  },
  {
    value: 'rewrite',
    label: 'In database',
    description: 'Absolute URLs live in content, config or templates (e.g. WordPress, imported dumps). Knecht rewrites every response so links keep working.',
  },
] as const

const WORKFLOW_STATUS_META: Partial<Record<RunStatus, RunStatusMeta>> = {
  success: RUN_STATUS_META.success,
  failed: RUN_STATUS_META.failed,
  cancelled: { ...RUN_STATUS_META.cancelled, text: 'var(--text-muted)' },
}

// Only finished runs count, so a workflow shows how it ended last, not what is in flight.
export function workflowStatusMeta(runs: { status: RunStatus }[]): RunStatusMeta | null {
  for (const r of runs) {
    const meta = WORKFLOW_STATUS_META[r.status]
    if (meta) return meta
  }
  return null
}

export interface ProjectActivity {
  open: number
  live: number
  prs: number
  lastActivityAt?: string | Date | null
}

interface TriggerSourceMeta {
  icon: string
  label: string
  color: string
}

const TRIGGER_SOURCE_META: Record<string, TriggerSourceMeta> = {
  manual: { icon: 'i-lucide-mouse-pointer-click', label: 'Manual', color: 'var(--text-primary)' },
  schedule: { icon: 'i-lucide-clock', label: 'Schedule', color: 'var(--status-orange)' },
  git: { icon: 'i-lucide-git-branch', label: 'Git', color: 'var(--text-default)' },
  tracker: { icon: 'i-lucide-ticket', label: 'Issue tracker', color: 'var(--status-amber)' },
  mention: { icon: 'i-lucide-at-sign', label: 'Mention', color: 'var(--status-amber)' },
  security: { icon: 'i-lucide-shield-alert', label: 'Security', color: 'var(--status-error)' },
  ...Object.fromEntries(INTEGRATION_IDS.map((id) => {
    const { icon, label, color } = INTEGRATION_UI[id]
    return [id, { icon, label, color }]
  })),
}

export function triggerSourceMeta(source: string): TriggerSourceMeta {
  return TRIGGER_SOURCE_META[source] ?? { icon: 'i-lucide-zap', label: source, color: 'var(--status-amber)' }
}

export function triggerMeta(trigger: { source: string, via: string | null }): TriggerSourceMeta {
  return triggerSourceMeta(trigger.via ?? trigger.source)
}

export function workflowTriggerMetas(triggers: { source: string, via: string | null }[]): TriggerSourceMeta[] {
  if (!triggers.length) return [triggerSourceMeta('manual')]
  return [...new Map(triggers.map(triggerMeta).map(m => [m.label, m])).values()]
}

export function projectIntegrations(repoProvider: IntegrationId, links?: Partial<Record<IntegrationId, string>>) {
  return [repoProvider, ...Object.keys(links ?? {}) as IntegrationId[]].map(integrationUi)
}

const UNKNOWN_OBJECT: SessionObjectMeta = { icon: 'i-lucide-circle-dot', label: 'Object', color: 'var(--text-default)', prefix: '' }

export function sessionObjectMeta(integration: IntegrationId, kind: ObjectKind): SessionObjectMeta {
  return INTEGRATION_UI[integration]?.objects[kind] ?? UNKNOWN_OBJECT
}

interface FrameworkMeta {
  label: string
  color: string
}

const UNKNOWN_FRAMEWORK: FrameworkMeta = { label: 'DDEV', color: 'var(--text-default)' }

export function frameworkMeta(type?: string | null): FrameworkMeta {
  if (!type) return UNKNOWN_FRAMEWORK
  const t = type.toLowerCase()
  const fw = FRAMEWORKS.find(f => f.id === t || (f.id === 'drupal' && t.startsWith('drupal')))
  return { label: fw?.label ?? type.toUpperCase(), color: fw?.color ?? 'var(--text-default)' }
}

const SEVERITY_META: Record<Severity, RunStatusMeta> = {
  critical: { dot: 'error', text: 'var(--chart-red)', label: 'Critical' },
  high: { dot: 'orange', text: 'var(--chart-orange)', label: 'High' },
  moderate: { dot: 'amber', text: 'var(--chart-amber)', label: 'Moderate' },
  low: { dot: 'neutral', text: 'var(--text-muted)', label: 'Low' },
  unknown: { dot: 'neutral', text: 'var(--text-dimmed)', label: 'Unknown' },
}

export const SEVERITY_COLOR: Record<Severity, string> = {
  critical: 'var(--chart-red)',
  high: 'var(--chart-orange)',
  moderate: 'var(--chart-amber)',
  low: 'var(--chart-neutral)',
  unknown: 'var(--ui-bg-accented)',
}

export function severityMeta(severity: Severity): RunStatusMeta {
  return SEVERITY_META[severity]
}

// det = deterministic, out = output, flow = if/loop
export type StepKind = 'det' | 'ai' | 'out' | 'flow' | 'trigger'

export const STEP_KIND_COLOR: Record<StepKind, string> = {
  det: 'var(--text-default)',
  ai: 'var(--status-orange)',
  out: 'var(--primary)',
  flow: 'var(--status-amber)',
  trigger: 'var(--status-amber)',
}

export type WorkflowStep = Step

// H3 puts the status message of a failed `$fetch` into `error.data.statusMessage`.
export function errMsg(e: unknown, fallback: string): string {
  return (e as { data?: { statusMessage?: string } }).data?.statusMessage ?? fallback
}

type TimeValue = Date | string | number | null | undefined

function toDate(value: TimeValue): Date | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date
    ? value
    : new Date(typeof value === 'number' ? value * 1000 : value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function timeAgo(value: TimeValue): string {
  const date = toDate(value)
  if (!date) return ''
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const mins = Math.floor(seconds / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

export function runDuration(start: TimeValue, end: TimeValue, now: number): string {
  const from = toDate(start)
  if (!from) return ''
  const to = toDate(end)?.getTime() ?? now
  return formatDuration((to - from.getTime()) / 1000)
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  if (seconds < 60) return `${seconds}s`
  const mins = Math.floor(seconds / 60)
  if (mins < 60) return `${mins}m ${seconds % 60}s`
  const hours = Math.floor(mins / 60)
  return `${hours}h ${String(mins % 60).padStart(2, '0')}m`
}
