import { eq, lt, sql } from 'drizzle-orm'
import type { ProjectIssue, ProjectPlan } from '@knecht-works/bote'
import { db, schema, type Executor } from '#server/db'
import { isAlert, type AlertSeverity, type SecuritySummary } from '#shared/utils/security'

const KEEP_MS = 30 * 24 * 60 * 60 * 1000

// Plans stored before bote's planProject have no seq and are made again.
const current = (row: typeof schema.securityPlans.$inferSelect) => typeof row.plan.seq === 'number'

export function getSecurityPlan(projectId: number) {
  const row = db.select().from(schema.securityPlans).where(eq(schema.securityPlans.projectId, projectId)).get()
  return row && current(row) ? row : undefined
}

export function listSecurityPlans() {
  return db.select().from(schema.securityPlans).all().filter(current)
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

// A project nobody opened for a month plans again on its next visit.
export function saveSecurityPlan(projectId: number, key: string, plan: ProjectPlan, plannedAt: Date): void {
  db.transaction((tx) => {
    tx.insert(schema.securityPlans)
      .values({ projectId, key, plan, plannedAt })
      .onConflictDoUpdate({ target: schema.securityPlans.projectId, set: { key, plan, plannedAt } })
      .run()
    tx.delete(schema.securityPlans).where(lt(schema.securityPlans.plannedAt, new Date(Date.now() - KEEP_MS))).run()
  })
}

export function deleteSecurityPlan(projectId: number, tx: Executor = db): void {
  tx.delete(schema.securityPlans).where(eq(schema.securityPlans.projectId, projectId)).run()
}
