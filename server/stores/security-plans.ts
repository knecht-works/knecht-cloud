import { eq, sql } from 'drizzle-orm'
import type { ProjectIssue, ProjectPlan } from '@knecht-works/bote'
import { db, schema, type Executor } from '#server/db'
import { isAlert, type AlertSeverity, type SecuritySummary } from '#shared/utils/security'

export function getSecurityPlan(projectId: number) {
  return db.select().from(schema.securityPlans).where(eq(schema.securityPlans.projectId, projectId)).get()
}

export function listSecurityPlans() {
  return db.select().from(schema.securityPlans).all()
}

// Read in SQL, so the project list never parses the installed packages of every plan.
export function securitySummaries(minSeverityOf: (projectId: number) => AlertSeverity): Map<number, SecuritySummary> {
  const plan = schema.securityPlans.plan
  const rows = db.select({
    projectId: schema.securityPlans.projectId,
    issues: sql<string | null>`json_extract(${plan}, '$.issues')`,
    closable: sql<string>`json_extract(${plan}, '$.closable')`,
  }).from(schema.securityPlans).all()
  return new Map(rows.filter(r => r.issues !== null).map(({ projectId, ...row }) => {
    const min = minSeverityOf(projectId)
    const issues = (JSON.parse(row.issues!) as ProjectIssue[]).filter(i => isAlert(i.severity, min))
    const ids = new Set(issues.map(i => i.id))
    const closable = (JSON.parse(row.closable) as string[]).filter(id => ids.has(id)).length
    return [projectId, { issues: issues.length, closable, severity: issues[0]?.severity ?? null }]
  }))
}

export function saveSecurityPlan(projectId: number, key: string, plan: ProjectPlan, plannedAt: Date): void {
  db.insert(schema.securityPlans)
    .values({ projectId, key, plan, plannedAt })
    .onConflictDoUpdate({ target: schema.securityPlans.projectId, set: { key, plan, plannedAt } })
    .run()
}

export function deleteSecurityPlan(projectId: number, tx: Executor = db): void {
  tx.delete(schema.securityPlans).where(eq(schema.securityPlans.projectId, projectId)).run()
}
