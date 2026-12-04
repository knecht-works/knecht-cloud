import type { Blocker, Ecosystem, Severity } from '@knecht-works/bote'

export interface SecurityIssue {
  id: string
  title: string
  url: string
  severity: Severity
}

export type LockManager = 'composer' | 'npm' | 'pnpm' | 'yarn'
export const SECURITY_FIX_KINDS = ['update', 'transitive', 'blocked', 'unresolved', 'unfixed'] as const
export type SecurityFixKind = typeof SECURITY_FIX_KINDS[number]

export interface SecurityFix {
  kind: SecurityFixKind
  package: string
  installed: string
  // Null when no release fixes any of the issues yet.
  target: string | null
  severity: Severity
  closes: SecurityIssue[]
  remaining: SecurityIssue[]
  // The manifest constraint that has to change before the update installs.
  constraint?: string
  unlocks?: { package: string, installed: string, target: string }[]
  blockedBy?: Blocker
}

export interface SecurityPlan {
  ecosystem: Ecosystem
  manager: LockManager
  fixes: SecurityFix[]
}

export interface ProjectSecurity {
  plans: SecurityPlan[]
}

export const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'moderate', 'low', 'unknown']

export function worstSeverity(items: { severity: Severity }[]): Severity {
  return SEVERITY_ORDER.find(s => items.some(i => i.severity === s)) ?? 'unknown'
}
