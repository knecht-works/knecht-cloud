import { and, desc, eq, inArray, isNotNull, isNull, lt, max, ne, or, sql, type SQL } from 'drizzle-orm'
import { createError } from 'h3'
import { db, schema, type Executor } from '#server/db'
import type { NewSession, Project, Session } from '#server/db/schema'
import type { SessionObject } from '#server/utils/sessions'
import { sessionHasActiveRun } from '#server/stores/runs'
import { sessionChanged } from '#server/utils/live'
import { getExecutingRun, sessionHasActiveFollowup } from '#server/stores/followups'
import { findObjectRow } from '#server/stores/session-objects'

export function getSessionRow(id: number): Session | undefined {
  return db.select().from(schema.sessions).where(eq(schema.sessions.id, id)).get()
}

export function requireSession(id: number): Session {
  const session = getSessionRow(id)
  if (!session) throw createError({ statusCode: 404, statusMessage: 'Session not found' })
  return session
}

export function findObjectSession(projectId: number, object: SessionObject): Session | undefined {
  const row = findObjectRow(projectId, object)
  return row && getSessionRow(row.sessionId)
}

export function sessionBase(session: Pick<Session, 'baseBranch'>, project: Pick<Project, 'defaultBranch'>): string {
  return session.baseBranch ?? project.defaultBranch
}

// A PR from the default branch into another base (main into release) must still never push the default branch.
export function isBaseBranch(branch: string, session: Pick<Session, 'baseBranch'>, project: Pick<Project, 'defaultBranch'>): boolean {
  return branch === sessionBase(session, project) || branch === project.defaultBranch
}

// The newest session working on `branch`; a base branch is nobody's work branch.
export function findBranchSession(project: Pick<Project, 'id' | 'defaultBranch'>, branch: string): Session | undefined {
  if (branch === project.defaultBranch) return undefined
  return db.select().from(schema.sessions)
    .where(and(
      eq(schema.sessions.projectId, project.id),
      eq(schema.sessions.branch, branch),
      or(isNull(schema.sessions.baseBranch), ne(schema.sessions.baseBranch, branch)),
    ))
    .orderBy(desc(schema.sessions.id))
    .get()
}

// Queued or running: work that still counts on what the session has.
export function sessionHasActiveWork(sessionId: number): boolean {
  return sessionHasActiveRun(sessionId) || sessionHasActiveFollowup(sessionId)
}

// Executing right now. Queued work may wait long for a slot, so on its own it keeps no environment up.
export function sessionHasRunningWork(sessionId: number): boolean {
  return !!getExecutingRun(sessionId)
}

export function listSessionIds(projectId?: number): number[] {
  return db.select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(projectId === undefined ? undefined : eq(schema.sessions.projectId, projectId))
    .all()
    .map(s => s.id)
}

export function listSessionsInEnvState(
  envState: Session['envState'],
  { projectId, seenBefore }: { projectId?: number, seenBefore?: Date } = {},
): Session[] {
  return db.select()
    .from(schema.sessions)
    .where(and(
      eq(schema.sessions.envState, envState),
      projectId === undefined ? undefined : eq(schema.sessions.projectId, projectId),
      seenBefore === undefined ? undefined : lt(schema.sessions.previewLastSeen, seenBefore),
    ))
    .orderBy(desc(schema.sessions.previewLastSeen))
    .all()
}

// Correlated: newest start, end or creation of a run or message in the scope the two conditions name.
const lastActivity = (runScope: SQL, followupScope: SQL) => sql<Date | null>`(select max(t) from (
  select max(coalesce(r.finished_at, r.started_at, r.created_at)) as t from runs r where ${runScope}
  union all
  select max(coalesce(f.finished_at, f.started_at, f.created_at)) from followups f where ${followupScope}
))`.mapWith(schema.runs.createdAt)

const sessionViewColumns = {
  session: schema.sessions,
  project: {
    fullName: schema.projects.fullName,
    ddevEnv: schema.projects.ddevEnv,
    devServer: schema.projects.devServer,
    previewPort: schema.projects.previewPort,
  },
  lastActivityAt: lastActivity(sql`r.session_id = ${schema.sessions.id}`, sql`f.session_id = ${schema.sessions.id}`),
}

export type SessionViewRow = NonNullable<ReturnType<typeof getSessionViewRow>>

export function getSessionViewRow(id: number) {
  return db.select(sessionViewColumns)
    .from(schema.sessions)
    .innerJoin(schema.projects, eq(schema.sessions.projectId, schema.projects.id))
    .where(eq(schema.sessions.id, id))
    .get()
}

// Only sessions with a run, the one with the newest run first.
export function listSessionViewRows(projectId: number | undefined, limit: number): SessionViewRow[] {
  const newest = db.select({ sessionId: schema.runs.sessionId, runId: max(schema.runs.id).as('run_id') })
    .from(schema.runs)
    .where(projectId === undefined ? undefined : eq(schema.runs.projectId, projectId))
    .groupBy(schema.runs.sessionId)
    .as('newest')
  return db.select(sessionViewColumns)
    .from(newest)
    .innerJoin(schema.sessions, eq(schema.sessions.id, newest.sessionId))
    .innerJoin(schema.projects, eq(schema.sessions.projectId, schema.projects.id))
    .orderBy(desc(newest.runId))
    .limit(limit)
    .all()
}

// The preview condition mirrors hasPreviewTarget for a booted session.
export function listProjectSessionCounts() {
  const s = schema.sessions
  const p = schema.projects
  return db.select({
    projectId: s.projectId,
    open: sql<number>`coalesce(sum(${s.status} = 'open'), 0)`,
    live: sql<number>`coalesce(sum(${s.envState} = 'up' and ${s.tier} = 'preview' and (json_array_length(${s.previewHosts}) > 0 or ${s.previewPort} is not null or coalesce(json_extract(${p.ddevEnv}, '$.detected.source'), 'ddev') = 'ddev')), 0)`,
    prs: sql<number>`coalesce(sum(${s.status} = 'open' and exists (select 1 from ${schema.runs} where ${schema.runs.sessionId} = ${s.id} and ${schema.runs.prUrl} is not null)), 0)`,
    lastActivityAt: lastActivity(sql`r.project_id = ${s.projectId}`, sql`f.session_id in (select fs.id from sessions fs where fs.project_id = ${s.projectId})`),
  }).from(s).innerJoin(p, eq(p.id, s.projectId)).groupBy(s.projectId).all()
}

export function createSession(values: NewSession): Session {
  return db.insert(schema.sessions).values(values).returning().get()
}

export function listSessionsWithEnvOperation(): Session[] {
  return db.select().from(schema.sessions).where(isNotNull(schema.sessions.envOperation)).all()
}

export function updateSession(id: number, patch: Partial<NewSession>): void {
  db.update(schema.sessions).set(patch).where(eq(schema.sessions.id, id)).run()
  sessionChanged(id)
}

// Compare-and-set: false when another writer moved the session first.
export function moveSession(id: number, from: Session['envState'][], patch: Partial<NewSession>): boolean {
  const moved = db.update(schema.sessions).set(patch).where(and(
    eq(schema.sessions.id, id),
    inArray(schema.sessions.envState, from),
  )).run().changes > 0
  if (moved) sessionChanged(id)
  return moved
}

// Silent: it runs on every proxied preview request and changes nothing the dashboard shows.
export function touchSessionPreview(id: number): void {
  db.update(schema.sessions).set({ previewLastSeen: new Date() }).where(eq(schema.sessions.id, id)).run()
}

export function deleteSession(id: number, tx: Executor = db): void {
  tx.delete(schema.sessions).where(eq(schema.sessions.id, id)).run()
}

export function deleteProjectSessions(projectId: number, tx: Executor = db): void {
  const deleted = tx.delete(schema.sessions).where(eq(schema.sessions.projectId, projectId)).returning({ id: schema.sessions.id }).all()
  sessionChanged(...deleted.map(s => s.id))
}
