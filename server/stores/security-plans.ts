import { eq, lt } from 'drizzle-orm'
import { db, schema, type Executor } from '#server/db'
import type { ProjectSecurity } from '#shared/utils/security'

const KEEP_MS = 30 * 24 * 60 * 60 * 1000

export function getSecurityPlan(projectId: number) {
  return db.select().from(schema.securityPlans).where(eq(schema.securityPlans.projectId, projectId)).get()
}

// A project nobody opened for a month plans again on its next visit.
export function saveSecurityPlan(projectId: number, key: string, plan: ProjectSecurity, plannedAt: Date): void {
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
