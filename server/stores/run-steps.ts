import { and, asc, desc, eq, gte, inArray, isNull, like } from 'drizzle-orm'
import { db, schema, type Executor } from '#server/db'
import { liveTopics } from '#shared/utils/live-topics'
import { emitTopics } from '#server/utils/live'
import { getRun, readRunLog } from '#server/stores/runs'

export type NewRunStep = typeof schema.runSteps.$inferInsert

function stepsChanged(...runIds: number[]): void {
  if (!runIds.length) return
  const sessions = db.selectDistinct({ id: schema.runs.sessionId }).from(schema.runs).where(inArray(schema.runs.id, runIds)).all()
  emitTopics(...sessions.map(s => liveTopics.session(s.id)))
}

export function listRunSteps(runId: number) {
  return db
    .select({
      id: schema.runSteps.id,
      stepIndex: schema.runSteps.stepIndex,
      stepId: schema.runSteps.stepId,
      type: schema.runSteps.type,
      origin: schema.runSteps.origin,
      params: schema.runSteps.params,
      status: schema.runSteps.status,
      error: schema.runSteps.error,
      attempt: schema.runSteps.attempt,
      parentStepId: schema.runSteps.parentStepId,
      iteration: schema.runSteps.iteration,
      logStart: schema.runSteps.logStart,
      replacedByRetry: schema.runSteps.replacedByRetry,
      startedAt: schema.runSteps.startedAt,
      finishedAt: schema.runSteps.finishedAt,
    })
    .from(schema.runSteps)
    .where(eq(schema.runSteps.runId, runId))
    .orderBy(asc(schema.runSteps.id))
    .all()
}

// Follow-up rows appended after the run finished are not part of the workflow's steps.
function listTopLevelSteps(runIds: number[]) {
  return db
    .select({ id: schema.runSteps.id, runId: schema.runSteps.runId, stepIndex: schema.runSteps.stepIndex, status: schema.runSteps.status })
    .from(schema.runSteps)
    .where(and(
      inArray(schema.runSteps.runId, runIds),
      isNull(schema.runSteps.parentStepId),
      eq(schema.runSteps.origin, 'workflow'),
      eq(schema.runSteps.replacedByRetry, false),
    ))
    .orderBy(asc(schema.runSteps.id))
    .all()
}

export function runHasWorkflowSteps(runId: number): boolean {
  return listTopLevelSteps([runId]).length > 0
}

export interface ResumePoint {
  fromIndex: number
  tailRowId: number | null
}

// Where a retry continues, by run.
export function resumePoints(runIds: number[]): Map<number, ResumePoint> {
  const last = new Map(listTopLevelSteps(runIds).map(s => [s.runId, s]))
  const after = (step: ReturnType<typeof last.get>): ResumePoint => {
    if (!step) return { fromIndex: 0, tailRowId: null }
    if (step.status === 'success') return { fromIndex: step.stepIndex + 1, tailRowId: null }
    return { fromIndex: step.stepIndex, tailRowId: step.id }
  }
  return new Map(runIds.map(id => [id, after(last.get(id))]))
}

export function resumePoint(runId: number): ResumePoint {
  return resumePoints([runId]).get(runId)!
}

export function listWorkflowStepOutputs(runId: number) {
  return db
    .select({ stepId: schema.runSteps.stepId, type: schema.runSteps.type, outputs: schema.runSteps.outputs })
    .from(schema.runSteps)
    .where(and(eq(schema.runSteps.runId, runId), eq(schema.runSteps.origin, 'workflow'), eq(schema.runSteps.replacedByRetry, false)))
    .orderBy(asc(schema.runSteps.id))
    .all()
}

// A step's log runs from its logStart to the next step's or retry's, in bytes.
export function readStepLog(runId: number, stepRowId: number): string | undefined {
  const steps = listRunSteps(runId)
  const start = steps.find(s => s.id === stepRowId)?.logStart
  if (start === undefined || start === null) return undefined
  const cuts = [...steps.map(s => s.logStart), ...(getRun(runId)?.retryLogStarts ?? [])]
  const end = cuts.filter((n): n is number => n !== null && n > start).sort((a, b) => a - b)[0]
  return readRunLog(runId, start, end).text
}

export function lastSuccessfulSessionStep(sessionId: number, type: string): { params: Record<string, unknown> | null } | undefined {
  return db
    .select({ params: schema.runSteps.params })
    .from(schema.runSteps)
    .innerJoin(schema.runs, eq(schema.runSteps.runId, schema.runs.id))
    .where(and(
      eq(schema.runs.sessionId, sessionId),
      eq(schema.runSteps.type, type),
      eq(schema.runSteps.status, 'success'),
      eq(schema.runSteps.replacedByRetry, false),
    ))
    .orderBy(desc(schema.runSteps.id))
    .get()
}

export function sessionsWithSuccessfulStep(sessionIds: number[], type: string): Set<number> {
  return new Set(db
    .selectDistinct({ id: schema.runs.sessionId })
    .from(schema.runSteps)
    .innerJoin(schema.runs, eq(schema.runSteps.runId, schema.runs.id))
    .where(and(
      inArray(schema.runs.sessionId, sessionIds),
      eq(schema.runSteps.type, type),
      eq(schema.runSteps.status, 'success'),
      eq(schema.runSteps.replacedByRetry, false),
    ))
    .all()
    .map(s => s.id))
}

export function latestSessionStep(sessionId: number, type: string): { id: number, runId: number } | undefined {
  return db
    .select({ id: schema.runSteps.id, runId: schema.runSteps.runId })
    .from(schema.runSteps)
    .innerJoin(schema.runs, eq(schema.runSteps.runId, schema.runs.id))
    .where(and(eq(schema.runs.sessionId, sessionId), eq(schema.runSteps.type, type)))
    .orderBy(desc(schema.runSteps.id))
    .get()
}

export function createRunStep(values: NewRunStep): number {
  const { id } = db.insert(schema.runSteps).values(values).returning({ id: schema.runSteps.id }).get()
  stepsChanged(values.runId)
  return id
}

export function updateRunStep(id: number, patch: Partial<NewRunStep>): void {
  const row = db.update(schema.runSteps).set(patch).where(eq(schema.runSteps.id, id)).returning({ runId: schema.runSteps.runId }).get()
  if (row) stepsChanged(row.runId)
}

export function failInterruptedSteps(error: string): void {
  const failed = db.update(schema.runSteps)
    .set({ status: 'failed', error, finishedAt: new Date() })
    .where(eq(schema.runSteps.status, 'running'))
    .returning({ runId: schema.runSteps.runId })
    .all()
  stepsChanged(...failed.map(r => r.runId))
}

// Kept rather than deleted so the replaced attempt's log stays with its steps.
export function replaceWorkflowStepsFrom(runId: number, fromRowId: number): void {
  db.update(schema.runSteps)
    .set({ replacedByRetry: true })
    .where(and(
      eq(schema.runSteps.runId, runId),
      gte(schema.runSteps.id, fromRowId),
      eq(schema.runSteps.origin, 'workflow'),
      eq(schema.runSteps.replacedByRetry, false),
    ))
    .run()
  stepsChanged(runId)
}

export function deleteRunSteps(runIds: number[], tx: Executor = db): void {
  if (!runIds.length) return
  tx.delete(schema.runSteps).where(inArray(schema.runSteps.runId, runIds)).run()
}

// What Knecht did with the preview before a turn of the agent.
export function lastTurnBoot(followupId: number) {
  return db.select().from(schema.runSteps)
    .where(and(eq(schema.runSteps.origin, 'followup'), like(schema.runSteps.stepId, `agent-%-${followupId}`)))
    .orderBy(desc(schema.runSteps.id))
    .get()
}

function sessionBoot(sessionId: number, order: typeof asc) {
  return db.select({ stepId: schema.runSteps.stepId, status: schema.runSteps.status, outputs: schema.runSteps.outputs }).from(schema.runSteps)
    .innerJoin(schema.runs, eq(schema.runSteps.runId, schema.runs.id))
    .where(and(eq(schema.runs.sessionId, sessionId), eq(schema.runSteps.origin, 'followup'), eq(schema.runSteps.type, 'ddev-start')))
    .orderBy(order(schema.runSteps.id))
    .get()
}

export const firstSessionBoot = (sessionId: number) => sessionBoot(sessionId, asc)
export const lastSessionBoot = (sessionId: number) => sessionBoot(sessionId, desc)
