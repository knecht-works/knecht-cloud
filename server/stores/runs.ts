import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, notInArray, sql, type SQL } from 'drizzle-orm'
import { createError } from 'h3'
import { db, schema, type Executor } from '#server/db'
import type { NewRun, Project, Run } from '#server/db/schema'
import { ACTIVE_STATUSES, type RunDiagnosis } from '#shared/utils/run'
import { flattenSteps } from '#shared/utils/workflow'
import { liveTopics } from '#shared/utils/live-topics'
import { emitRunLog, emitTopics, type RunLogChunk } from '#server/utils/live'
import { appendRunLogFile, readRunLogBytes, readRunLogSlice, removeRunLogs } from '#server/utils/run-logs'
import { primaryObjectId } from '#server/stores/session-objects'

type RunStatus = Run['status']
type FinalStatus = 'success' | 'failed' | 'cancelled'

const ENDED: RunStatus[] = ['success', 'failed', 'cancelled']

const runSessionColumns = {
  envState: schema.sessions.envState,
  previewHosts: schema.sessions.previewHosts,
  tier: schema.sessions.tier,
  previewPort: schema.sessions.previewPort,
  projectEnv: schema.projects.ddevEnv,
  projectDevServer: schema.projects.devServer,
  projectPreviewPort: schema.projects.previewPort,
  objectIntegration: schema.sessionObjects.integration,
  objectKind: schema.sessionObjects.kind,
  objectKey: schema.sessionObjects.key,
  objectTitle: schema.sessionObjects.title,
  objectUrl: schema.sessionObjects.url,
  sessionStatus: schema.sessions.status,
  baseBranch: schema.sessions.baseBranch,
}

// The run's own object, else its session's primary one.
const runObjectJoin = eq(schema.sessionObjects.id, sql`coalesce(${schema.runs.objectId}, ${primaryObjectId(schema.runs.sessionId)})`)

const runListColumns = {
  id: schema.runs.id,
  projectId: schema.runs.projectId,
  project: schema.projects.fullName,
  sessionId: schema.runs.sessionId,
  workflow: schema.runs.workflow,
  title: schema.runs.title,
  workflowId: schema.runs.workflowId,
  kind: schema.runs.kind,
  status: schema.runs.status,
  ...runSessionColumns,
  steps: schema.runs.steps,
  trigger: schema.runs.trigger,
  triggerId: schema.runs.triggerId,
  startedAt: schema.runs.startedAt,
  finishedAt: schema.runs.finishedAt,
  createdAt: schema.runs.createdAt,
  lastActivityAt: sql<Date>`(select max(t) from (
    select max(coalesce(r.finished_at, r.started_at, r.created_at)) as t from runs r where r.session_id = ${schema.runs.sessionId}
    union all
    select max(coalesce(f.finished_at, f.started_at, f.created_at)) from followups f where f.session_id = ${schema.runs.sessionId}
  ))`.mapWith(schema.runs.createdAt),
  failureDiagnosis: schema.runs.failureDiagnosis,
  // The newest failed step: a failed if or loop only wraps the child after it.
  failedStep: sql<string | null>`case when ${schema.runs.status} = 'failed' then (
    select s.step_id || ': ' || substr(s.error, 1, 300) from run_steps s
    where s.run_id = ${schema.runs.id} and s.status = 'failed' and s.origin = 'workflow' and not s.replaced_by_retry and s.error is not null
    order by s.id desc limit 1
  ) end`,
  retryLogStarts: schema.runs.retryLogStarts,
  branch: schema.runs.branch,
  prUrl: schema.runs.prUrl,
}

export function getRun(id: number): Run | undefined {
  return db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()
}

export function requireRun(id: number): Run {
  const run = getRun(id)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'Run not found' })
  return run
}

export function getRunView(id: number) {
  return db
    .select(runListColumns)
    .from(schema.runs)
    .innerJoin(schema.projects, eq(schema.runs.projectId, schema.projects.id))
    .innerJoin(schema.sessions, eq(schema.runs.sessionId, schema.sessions.id))
    .leftJoin(schema.sessionObjects, runObjectJoin)
    .where(eq(schema.runs.id, id))
    .get()
}

export function listRunViews(projectId: number | undefined, limit: number, status?: RunStatus) {
  return db
    .select(runListColumns)
    .from(schema.runs)
    .innerJoin(schema.projects, eq(schema.runs.projectId, schema.projects.id))
    .innerJoin(schema.sessions, eq(schema.runs.sessionId, schema.sessions.id))
    .leftJoin(schema.sessionObjects, runObjectJoin)
    .where(and(
      projectId === undefined ? undefined : eq(schema.runs.projectId, projectId),
      status === undefined ? undefined : eq(schema.runs.status, status),
    ))
    .orderBy(desc(schema.runs.id))
    .limit(limit)
    .all()
}

export function listRunStats(since: Date) {
  return db
    .select({
      projectId: schema.runs.projectId,
      workflowId: schema.runs.workflowId,
      status: schema.runs.status,
      trigger: schema.runs.trigger,
      startedAt: schema.runs.startedAt,
      finishedAt: schema.runs.finishedAt,
      createdAt: schema.runs.createdAt,
    })
    .from(schema.runs)
    .where(gte(schema.runs.createdAt, since))
    .all()
}

export function listSessionRunSummaries(sessionId: number) {
  return db.select({
    id: schema.runs.id,
    workflow: schema.runs.workflow,
    kind: schema.runs.kind,
    status: schema.runs.status,
    prUrl: schema.runs.prUrl,
    createdAt: schema.runs.createdAt,
    finishedAt: schema.runs.finishedAt,
    steps: schema.runs.steps,
  }).from(schema.runs)
    .where(eq(schema.runs.sessionId, sessionId))
    .orderBy(asc(schema.runs.id))
    .all()
    .map(({ steps, ...run }) => ({
      ...run,
      freshContext: flattenSteps(steps ?? []).some(s => s.type === 'ai' && s.freshContext),
    }))
}

export function latestSessionRun(sessionId: number): Run | undefined {
  return db.select().from(schema.runs)
    .where(eq(schema.runs.sessionId, sessionId))
    .orderBy(desc(schema.runs.id))
    .get()
}

export function firstSessionRun(sessionId: number): Run | undefined {
  return db.select().from(schema.runs)
    .where(eq(schema.runs.sessionId, sessionId))
    .orderBy(asc(schema.runs.id))
    .get()
}

export function latestWorkflowRun(sessionId: number): Run | undefined {
  return db.select().from(schema.runs)
    .where(and(eq(schema.runs.sessionId, sessionId), eq(schema.runs.kind, 'workflow')))
    .orderBy(desc(schema.runs.id))
    .get()
}

export function latestSessionActor(sessionId: number): Run['actor'] {
  return db.select({ actor: schema.runs.actor })
    .from(schema.runs)
    .where(and(eq(schema.runs.sessionId, sessionId), isNotNull(schema.runs.actor)))
    .orderBy(desc(schema.runs.id))
    .get()?.actor ?? null
}

// Actor ids belong to one integration: whoever gave Knecht this object, not a person from another tool.
export function latestObjectActor(sessionId: number, objectId: number): Run['actor'] {
  return db.select({ actor: schema.runs.actor })
    .from(schema.runs)
    .where(and(eq(schema.runs.sessionId, sessionId), eq(schema.runs.objectId, objectId), isNotNull(schema.runs.actor)))
    .orderBy(desc(schema.runs.id))
    .get()?.actor ?? null
}

export function latestSessionPrUrl(sessionId: number): string | null {
  return db.select({ prUrl: schema.runs.prUrl })
    .from(schema.runs)
    .where(and(eq(schema.runs.sessionId, sessionId), isNotNull(schema.runs.prUrl)))
    .orderBy(desc(schema.runs.id))
    .get()?.prUrl ?? null
}

export function getRunningWorkflowRun(sessionId: number): Run | undefined {
  return db.select().from(schema.runs)
    .where(and(eq(schema.runs.sessionId, sessionId), eq(schema.runs.status, 'running'), eq(schema.runs.kind, 'workflow')))
    .get()
}

export function sessionHasRunTitle(sessionId: number): boolean {
  return !!db.select({ id: schema.runs.id }).from(schema.runs)
    .where(and(eq(schema.runs.sessionId, sessionId), isNotNull(schema.runs.title)))
    .get()
}

export function sessionHasRuns(sessionId: number): boolean {
  return !!db.select({ id: schema.runs.id }).from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).get()
}

export function sessionHasActiveRun(sessionId: number): boolean {
  return !!db.select({ id: schema.runs.id })
    .from(schema.runs)
    .where(and(eq(schema.runs.sessionId, sessionId), inArray(schema.runs.status, ACTIVE_STATUSES)))
    .get()
}

export function workflowRanOnVersion(workflowId: number, sessionId: number, objectId: number | null, version: string): boolean {
  return !!db.select({ id: schema.runs.id })
    .from(schema.runs)
    .where(and(
      eq(schema.runs.workflowId, workflowId),
      eq(schema.runs.sessionId, sessionId),
      objectId === null ? isNull(schema.runs.objectId) : eq(schema.runs.objectId, objectId),
      eq(schema.runs.objectVersion, version),
    ))
    .get()
}

export function workflowRanOnProjectVersion(workflowId: number, projectId: number, version: string): boolean {
  return !!db.select({ id: schema.runs.id })
    .from(schema.runs)
    .where(and(
      eq(schema.runs.workflowId, workflowId),
      eq(schema.runs.projectId, projectId),
      isNull(schema.runs.objectId),
      eq(schema.runs.objectVersion, version),
    ))
    .get()
}

// Not a mention's run: between two of its turns it is running although nothing executes, and the next turn has to start.
export function listRunningWorkflowRunSessionIds(): number[] {
  return db.select({ sessionId: schema.runs.sessionId })
    .from(schema.runs)
    .where(and(eq(schema.runs.status, 'running'), eq(schema.runs.kind, 'workflow')))
    .all()
    .map(r => r.sessionId)
}

// A mention run is executed by its follow-up, so only workflow runs are dispatched.
export function listQueuedWorkflowRuns(): { run: Pick<Run, 'id' | 'sessionId'>, project: Project }[] {
  return db
    .select({
      run: { id: schema.runs.id, sessionId: schema.runs.sessionId },
      project: schema.projects,
    })
    .from(schema.runs)
    .innerJoin(schema.projects, eq(schema.runs.projectId, schema.projects.id))
    .where(and(eq(schema.runs.status, 'queued'), eq(schema.runs.kind, 'workflow')))
    .orderBy(asc(schema.runs.id))
    .all()
}

export function latestTriggerRunSessionId(trigger: string, workflowId: number, projectId: number): number | undefined {
  return db.select({ sessionId: schema.runs.sessionId }).from(schema.runs)
    .where(and(eq(schema.runs.trigger, trigger), eq(schema.runs.workflowId, workflowId), eq(schema.runs.projectId, projectId)))
    .orderBy(desc(schema.runs.id))
    .get()?.sessionId
}

export function findQueuedTriggerRun(trigger: string, workflowId: number, projectId: number): Run | undefined {
  return db.select().from(schema.runs)
    .where(and(
      eq(schema.runs.trigger, trigger),
      eq(schema.runs.workflowId, workflowId),
      eq(schema.runs.projectId, projectId),
      eq(schema.runs.status, 'queued'),
    ))
    .get()
}

export function listRunningWorkflowRunIds(projectId: number): number[] {
  return db.select({ id: schema.runs.id })
    .from(schema.runs)
    .where(and(eq(schema.runs.projectId, projectId), eq(schema.runs.kind, 'workflow'), eq(schema.runs.status, 'running')))
    .all()
    .map(r => r.id)
}

export function listSessionRunIds(sessionId: number): number[] {
  return db.select({ id: schema.runs.id }).from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all().map(r => r.id)
}

export function listProjectRunIds(projectId: number, tx: Executor = db): number[] {
  return tx.select({ id: schema.runs.id }).from(schema.runs).where(eq(schema.runs.projectId, projectId)).all().map(r => r.id)
}

export function listRunIds(): number[] {
  return db.select({ id: schema.runs.id }).from(schema.runs).all().map(r => r.id)
}

export function runLogBytes(runId: number): number {
  return readRunLogBytes(runId)
}

export function readRunLog(runId: number, fromByte: number, toByte?: number): RunLogChunk {
  return readRunLogSlice(runId, fromByte, toByte)
}

export function runsChanged(ids: number[]): void {
  emitTopics(liveTopics.runs, ...ids.map(liveTopics.run))
}

// Run views join their session and its other work, so a session change is a change of its runs.
export function sessionChanged(sessionId: number): void {
  runsChanged(listSessionRunIds(sessionId))
}

export function createRun(values: NewRun): Run {
  const run = db.insert(schema.runs).values(values).returning().get()
  sessionChanged(run.sessionId)
  return run
}

type RunLifecycle = 'status' | 'startedAt' | 'finishedAt'

export function updateRun(id: number, patch: Partial<Omit<NewRun, RunLifecycle>>): void {
  db.update(schema.runs).set(patch).where(eq(schema.runs.id, id)).run()
  runsChanged([id])
}

// The only write of a status: a run that already moved on stays as it is.
function moveRuns(which: SQL | undefined, from: readonly RunStatus[], patch: Partial<NewRun> & { status: RunStatus }, tx: Executor = db): Pick<Run, 'id' | 'sessionId'>[] {
  const moved = tx.update(schema.runs)
    .set(patch)
    .where(and(which, inArray(schema.runs.status, from)))
    .returning({ id: schema.runs.id, sessionId: schema.runs.sessionId })
    .all()
  for (const run of moved) sessionChanged(run.sessionId)
  return moved
}

export function appendRunLog(runId: number, text: string): void {
  const exists = !!db.select({ id: schema.runs.id }).from(schema.runs).where(eq(schema.runs.id, runId)).get()
  if (!exists) return
  const end = appendRunLogFile(runId, text)
  emitRunLog(runId, { text, end })
}

// A cancel can land while the run sits queued; the claim must lose that race.
export function claimQueuedRun(id: number): boolean {
  const run = getRun(id)
  // Cut here and not when the retry is clicked: until now the attempt before may still have been writing.
  const retryLogStarts = run?.startedAt ? [...run.retryLogStarts, runLogBytes(id)] : undefined
  return moveRuns(eq(schema.runs.id, id), ['queued'], { status: 'running', startedAt: new Date(), finishedAt: null, retryLogStarts }).length > 0
}

export function failQueuedRun(id: number): boolean {
  return moveRuns(eq(schema.runs.id, id), ['queued'], { status: 'failed', finishedAt: new Date() }).length > 0
}

// For the attempt that runs. After a cancel and a retry the row is queued or cancelled until this attempt is gone
// (the dispatcher starts no run twice at once), so an old attempt never ends a new one.
export function finishRunningRun(id: number, status: FinalStatus): boolean {
  return moveRuns(eq(schema.runs.id, id), ['running'], { status, finishedAt: new Date() }).length > 0
}

export function cancelActiveRun(id: number): boolean {
  return moveRuns(eq(schema.runs.id, id), ACTIVE_STATUSES, { status: 'cancelled', finishedAt: new Date() }).length > 0
}

export function retryEndedRun(id: number): boolean {
  return moveRuns(eq(schema.runs.id, id), ['failed', 'cancelled'], { status: 'queued', finishedAt: null, failureDiagnosis: null }).length > 0
}

// A mention's run follows its turns: only server/stores/followups.ts moves it, in the transaction that moves the turn.
const isMention = eq(schema.runs.kind, 'mention')

export function startMentionRun(id: number, tx: Executor): void {
  moveRuns(and(eq(schema.runs.id, id), isMention), ['queued'], { status: 'running', startedAt: new Date() }, tx)
}

export function endMentionRun(id: number, status: FinalStatus, tx: Executor): void {
  moveRuns(and(eq(schema.runs.id, id), isMention), ACTIVE_STATUSES, { status, finishedAt: new Date() }, tx)
}

export function requeueMentionRun(id: number, tx: Executor): void {
  moveRuns(and(eq(schema.runs.id, id), isMention), ENDED, { status: 'queued', finishedAt: null }, tx)
}

export function cancelMentionRuns(scope: { sessionId: number } | { runId: number }, tx: Executor): number[] {
  const which = 'runId' in scope ? eq(schema.runs.id, scope.runId) : eq(schema.runs.sessionId, scope.sessionId)
  return moveRuns(and(which, isMention), ACTIVE_STATUSES, { status: 'cancelled', finishedAt: new Date() }, tx).map(r => r.id)
}

export function failMentionRunsExcept(working: number[], tx: Executor): void {
  moveRuns(and(isMention, notInArray(schema.runs.id, working)), ACTIVE_STATUSES, { status: 'failed', finishedAt: new Date() }, tx)
}

// A retry reuses the id, so finishedAt tells which failed attempt the diagnosis belongs to.
export function setRunDiagnosis(id: number, finishedAt: Date, diagnosis: RunDiagnosis | null): void {
  const written = db.update(schema.runs)
    .set({ failureDiagnosis: diagnosis })
    .where(and(eq(schema.runs.id, id), eq(schema.runs.status, 'failed'), eq(schema.runs.finishedAt, finishedAt)))
    .run()
    .changes > 0
  if (written) runsChanged([id])
}

export function clearPendingDiagnoses(): void {
  db.update(schema.runs)
    .set({ failureDiagnosis: null })
    .where(sql`json_extract(${schema.runs.failureDiagnosis}, '$.state') = 'pending'`)
    .run()
}

export function failInterruptedRuns(note: string): Pick<Run, 'id' | 'sessionId'>[] {
  const failed = moveRuns(eq(schema.runs.kind, 'workflow'), ['running'], {
    status: 'failed',
    finishedAt: new Date(),
    failureDiagnosis: { state: 'done', summary: 'Knecht restarted while the last run was working, so it was cut off.', steps: [] },
  })
  for (const run of failed) appendRunLog(run.id, note)
  return failed
}

export function unlinkWorkflowRuns(workflowId: number, tx: Executor = db): void {
  const unlinked = tx.update(schema.runs).set({ workflowId: null }).where(eq(schema.runs.workflowId, workflowId)).returning({ id: schema.runs.id }).all()
  runsChanged(unlinked.map(r => r.id))
}

export function deleteRun(id: number): void {
  db.delete(schema.runs).where(eq(schema.runs.id, id)).run()
  removeRunLogs([id])
  runsChanged([id])
}

export function deleteProjectRuns(projectId: number, tx: Executor = db): void {
  tx.delete(schema.runs).where(eq(schema.runs.projectId, projectId)).run()
  runsChanged([])
}
