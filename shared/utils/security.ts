import type { ActionKind, ProjectAction, ProjectPlan, Severity } from '@knecht-works/bote'
import { frameworkEcosystem } from './frameworks'

// What the dashboard shows of a plan: the installed packages stay on the server.
export type SecurityPlanView = Omit<ProjectPlan, 'installed' | 'ignoreIds'>

export interface ProjectSecurity {
  plan: SecurityPlanView | null
  checks: SecurityChecks
  plannedAt: number | null
  planning: boolean
  error: string | null
  // The workflow the project's security trigger runs. A paused one starts nothing.
  automation: SecurityWorkflowRef & { paused: boolean } | null
  // The workflow a project without automation is offered to join.
  sharedWorkflow: SecurityWorkflowRef | null
}

export interface SecurityWorkflowRef {
  workflowId: number
  workflowName: string
}

export interface SecuritySummary {
  issues: number
  closable: number
  severity: Severity | null
}

// In the order bote sorts the actions. The dashboard imports no runtime code from bote, which needs Node.
export const ACTION_LABELS: Record<ActionKind, string> = {
  update: 'Update in the manifest',
  refresh: 'Plain update',
  blocked: 'Held back',
  unresolved: 'Needs a manual look',
  unfixed: 'No fixed release yet',
}

export const actionKey = (a: Pick<ProjectAction, 'kind' | 'manager' | 'package' | 'installed'>): string => `${a.kind}:${a.manager}:${a.package}@${a.installed}`

export const ALERT_SEVERITIES = ['critical', 'high', 'moderate', 'low'] as const
export type AlertSeverity = typeof ALERT_SEVERITIES[number]

// Unknown ranks between high and moderate, as bote sorts it.
const RANK: Record<Severity, number> = { critical: 0, high: 1, unknown: 2, moderate: 3, low: 4 }
// A security trigger's severity filter value that follows the project's minimum severity setting.
export const PROJECT_MINIMUM = 'project-minimum'

export const isAlert = (severity: Severity, min: AlertSeverity): boolean => RANK[severity] <= RANK[min]

export interface SecurityChecks {
  minSeverity: AlertSeverity
  composer: boolean
  npm: boolean
  npmDir: string
}

type ProjectChecks = { framework: string | null, securityMinSeverity: AlertSeverity | null, securityNpm: boolean | null, securityNpmDir: string }
type GlobalChecks = { securityMinSeverity: AlertSeverity, securityNpm: boolean }

// A Node project always checks npm by default; the global switch adds npm to the other projects.
export function securityChecks(project: ProjectChecks, settings: GlobalChecks): SecurityChecks {
  const ecosystem = frameworkEcosystem(project.framework)
  const npm = project.securityNpm ?? (ecosystem !== 'Packagist' || settings.securityNpm)
  return {
    minSeverity: project.securityMinSeverity ?? settings.securityMinSeverity,
    composer: ecosystem !== 'npm',
    npm,
    npmDir: npm ? project.securityNpmDir : '',
  }
}
