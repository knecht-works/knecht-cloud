import { and, asc, desc, eq, gte, inArray, isNull } from 'drizzle-orm'
import { db, schema, type Executor } from '#server/db'
import { liveTopics } from '#shared/utils/live-topics'
import { emitTopics } from '#server/utils/live'
import { getRun, readRunLog } from '#server/stores/runs'

export type NewRunStep = typeof schema.runSteps.$inferInsert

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
export function listTopLevelWorkflowSteps(runId: number) {
  return db
    .select({ id: schema.runSteps.id, stepIndex: schema.runSteps.stepIndex, status: schema.runSteps.status })
    .from(schema.runSteps)
    .where(and(
      eq(schema.runSteps.runId, runId),
      isNull(schema.runSteps.parentStepId),
      eq(schema.runSteps.origin, 'workflow'),
      eq(schema.runSteps.replacedByRetry, false),
    ))
    .orderBy(asc(schema.runSteps.id))
    .all()
}

// Where a retry continues.
export function resumePoint(runId: number): { fromIndex: number, tailRowId: number | null } {
  const top = listTopLevelWorkflowSteps(runId)
  const last = top.at(-1)
  if (!last) return { fromIndex: 0, tailRowId: null }
  if (last.status === 'success') return { fromIndex: last.stepIndex + 1, tailRowId: null }
  return { fromIndex: last.stepIndex, tailRowId: last.id }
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
  emitTopics(liveTopics.run(values.runId))
  return id
}

export function updateRunStep(id: number, patch: Partial<NewRunStep>): void {
  const row = db.update(schema.runSteps).set(patch).where(eq(schema.runSteps.id, id)).returning({ runId: schema.runSteps.runId }).get()
  if (row) emitTopics(liveTopics.run(row.runId))
}

export function failInterruptedSteps(error: string): void {
  const failed = db.update(schema.runSteps)
    .set({ status: 'failed', error, finishedAt: new Date() })
    .where(eq(schema.runSteps.status, 'running'))
    .returning({ runId: schema.runSteps.runId })
    .all()
  emitTopics(...failed.map(r => liveTopics.run(r.runId)))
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
  emitTopics(liveTopics.run(runId))
}

export function deleteRunSteps(runIds: number[], tx: Executor = db): void {
  if (!runIds.length) return
  tx.delete(schema.runSteps).where(inArray(schema.runSteps.runId, runIds)).run()
  emitTopics(...runIds.map(liveTopics.run))
}
