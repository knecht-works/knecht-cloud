import { and, asc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm'
import { db, schema, type Executor } from '#server/db'
import type { Followup, NewFollowup, Run } from '#server/db/schema'
import type { IntegrationId } from '#shared/utils/integrations'
import { PREVIEW_ACTIONS, type PreviewAction } from '#shared/utils/followup'
import { ACTIVE_STATUSES } from '#shared/utils/run'
import { emitLive, sessionChanged } from '#server/utils/live'
import { deleteAgentItems } from '#server/stores/agent-items'
import { cancelMentionRuns, endMentionRun, failMentionRunsExcept, getRun, getRunningWorkflowRun, requeueMentionRun, startMentionRun } from '#server/stores/runs'

type Scope = { runId: number } | { sessionId: number } | { sessionIds: number[] }

// Workflow turns mirror a run's ai step: follow-up status and cancellation leave them to the run.
const USER_FOLLOWUP = ne(schema.followups.origin, 'workflow')

export const followupColumns = {
  id: schema.followups.id,
  runId: schema.followups.runId,
  prompt: schema.followups.prompt,
  model: schema.followups.model,
  attachments: schema.followups.attachments,
  requestedBy: schema.followups.requestedBy,
  origin: schema.followups.origin,
  via: sql<IntegrationId | null>`(select ${schema.sessionObjects.integration} from ${schema.sessionObjects} where ${schema.sessionObjects.id} = ${schema.followups.objectId} and ${schema.followups.origin} = 'mention')`,
  freshContext: schema.followups.freshContext,
  status: schema.followups.status,
  error: schema.followups.error,
  createdAt: schema.followups.createdAt,
  startedAt: schema.followups.startedAt,
  finishedAt: schema.followups.finishedAt,
}

function scoped(scope: Scope) {
  if ('runId' in scope) return eq(schema.followups.runId, scope.runId)
  if ('sessionId' in scope) return eq(schema.followups.sessionId, scope.sessionId)
  return inArray(schema.followups.sessionId, scope.sessionIds)
}

export function getFollowup(id: number): Followup | undefined {
  return db.select().from(schema.followups).where(eq(schema.followups.id, id)).get()
}

export function listSessionFollowups(sessionId: number): Followup[] {
  return db.select().from(schema.followups).where(eq(schema.followups.sessionId, sessionId)).orderBy(asc(schema.followups.id)).all()
}

export function getFollowupView(id: number) {
  return db.select({ ...followupColumns, sessionId: schema.followups.sessionId }).from(schema.followups).where(eq(schema.followups.id, id)).get()
}

export function listSessionFollowupViews(sessionId: number) {
  return db.select(followupColumns).from(schema.followups)
    .where(eq(schema.followups.sessionId, sessionId))
    .orderBy(asc(schema.followups.id))
    .all()
}

export function listFollowupIds(scope: Scope): number[] {
  if ('sessionIds' in scope && !scope.sessionIds.length) return []
  return db.select({ id: schema.followups.id }).from(schema.followups).where(scoped(scope)).all().map(f => f.id)
}

export function sessionHasActiveFollowup(sessionId: number): boolean {
  return !!db.select({ id: schema.followups.id })
    .from(schema.followups)
    .where(and(eq(schema.followups.sessionId, sessionId), inArray(schema.followups.status, ACTIVE_STATUSES), USER_FOLLOWUP))
    .get()
}

// By session, when the newest message that carries the work on began. One that failed or was cancelled does not.
export function lastMessageTimes(sessionIds: number[]): Map<number, Date> {
  const { sessionId, startedAt, createdAt, origin, status } = schema.followups
  const rows = db.select({ sessionId, at: sql`max(coalesce(${startedAt}, ${createdAt}))`.mapWith(createdAt) })
    .from(schema.followups)
    .where(and(inArray(sessionId, sessionIds), ne(origin, 'workflow'), ne(status, 'failed')))
    .groupBy(sessionId)
    .all()
  return new Map(rows.map(r => [r.sessionId, r.at]))
}

export function getRunningFollowup(sessionId: number): Followup | undefined {
  return db.select().from(schema.followups)
    .where(and(eq(schema.followups.sessionId, sessionId), eq(schema.followups.status, 'running'), USER_FOLLOWUP))
    .get()
}

// The run whose work executes in the session. A mention's run can be 'running' and still only wait for its next turn.
export function getExecutingRun(sessionId: number): Run | undefined {
  const turn = getRunningFollowup(sessionId)
  return turn ? getRun(turn.runId) : getRunningWorkflowRun(sessionId)
}

export function listRunningFollowupSessionIds(): number[] {
  return db.select({ sessionId: schema.followups.sessionId })
    .from(schema.followups)
    .where(and(eq(schema.followups.status, 'running'), USER_FOLLOWUP))
    .all()
    .map(f => f.sessionId)
}

export function listQueuedFollowups(): Pick<Followup, 'id' | 'sessionId'>[] {
  return db.select({ id: schema.followups.id, sessionId: schema.followups.sessionId })
    .from(schema.followups)
    .where(eq(schema.followups.status, 'queued'))
    .orderBy(asc(schema.followups.id))
    .all()
}

export function queuedAgentFollowup(scope: { runId: number } | { sessionId: number }): Followup | undefined {
  return db.select().from(schema.followups)
    .where(and(scoped(scope), eq(schema.followups.origin, 'agent'), eq(schema.followups.status, 'queued')))
    .get()
}

export function createFollowup(values: NewFollowup): Followup {
  const followup = db.insert(schema.followups).values(values).returning().get()
  followupsChanged([followup.id])
  return followup
}

const ACTION_ORDER = Object.keys(PREVIEW_ACTIONS) as PreviewAction[]

// Continues a turn that has ended. One that already waits takes it over, unless it answers a thread.
export function continueFollowup(values: NewFollowup): void {
  const queued = queuedAgentFollowup({ sessionId: values.sessionId })
  if (!queued || answersThread(queued)) {
    createFollowup(values)
    return
  }
  const previewAction = ACTION_ORDER.findLast(a => a === queued.previewAction || a === values.previewAction) ?? null
  const prompt = [queued.prompt, values.prompt].filter(Boolean).join('\n\n')
  db.update(schema.followups).set({ previewAction, prompt }).where(eq(schema.followups.id, queued.id)).run()
  followupsChanged([queued.id])
}

function followupsChanged(ids: number[]): void {
  for (const id of ids) {
    const row = getFollowupView(id)
    if (!row) continue
    const { sessionId, ...followup } = row
    emitLive({ type: 'followup', sessionId, followup })
    sessionChanged(sessionId)
  }
}

// The agent continues a mention in turns of its own, which then have a thread to answer as well.
export function answersThread(followup: Pick<Followup, 'origin' | 'replyTo'>): boolean {
  return followup.origin === 'mention' || (followup.origin === 'agent' && !!followup.replyTo)
}

const ANSWERS_THREAD = or(eq(schema.followups.origin, 'mention'), and(eq(schema.followups.origin, 'agent'), isNotNull(schema.followups.replyTo)))

// A mention's run is in work for as long as one of its turns is.
function runsWithActiveTurn(tx: Executor): number[] {
  return tx.select({ runId: schema.followups.runId }).from(schema.followups)
    .where(and(inArray(schema.followups.status, ACTIVE_STATUSES), ANSWERS_THREAD))
    .all()
    .map(f => f.runId)
}

function endRunOfTurn(turn: Followup, status: 'success' | 'failed' | 'cancelled', tx: Executor): void {
  if (answersThread(turn) && !runsWithActiveTurn(tx).includes(turn.runId)) endMentionRun(turn.runId, status, tx)
}

// Claim-first: the fast lane and the dispatcher can both start a follow-up without double-running it.
export function claimQueuedFollowup(id: number): Followup | undefined {
  const claimed = db.transaction((tx) => {
    const turn = tx.update(schema.followups)
      .set({ status: 'running', startedAt: new Date() })
      .where(and(eq(schema.followups.id, id), eq(schema.followups.status, 'queued')))
      .returning().get()
    if (turn && answersThread(turn)) startMentionRun(turn.runId, tx)
    return turn
  })
  if (claimed) followupsChanged([id])
  return claimed
}

// The chat shows a cancelled turn as a failed one, its run tells the two apart.
export function finishRunningFollowup(id: number, outcome: 'success' | 'failed' | 'cancelled', error: string | null = null): boolean {
  const finished = db.transaction((tx) => {
    const turn = tx.update(schema.followups)
      .set({ status: outcome === 'success' ? 'success' : 'failed', error: outcome === 'cancelled' ? 'Cancelled' : error, finishedAt: new Date() })
      .where(and(eq(schema.followups.id, id), eq(schema.followups.status, 'running')))
      .returning().get()
    if (turn) endRunOfTurn(turn, outcome, tx)
    return !!turn
  })
  if (finished) followupsChanged([id])
  return finished
}

// The failed turn is reused as is (prompt, model, attachments): its transcript starts over.
export function retryFailedFollowup(id: number): boolean {
  const retried = db.transaction((tx) => {
    const turn = tx.update(schema.followups)
      .set({ status: 'queued', error: null, startedAt: null, finishedAt: null })
      .where(and(eq(schema.followups.id, id), eq(schema.followups.status, 'failed')))
      .returning().get()
    if (!turn) return false
    deleteAgentItems({ followupIds: [id] }, tx)
    if (answersThread(turn)) requeueMentionRun(turn.runId, tx)
    return true
  })
  const row = retried && getFollowupView(id)
  if (row) {
    const { sessionId, ...followup } = row
    emitLive({ type: 'followup-reset', sessionId, followup })
    sessionChanged(sessionId)
  }
  return retried
}

// A mention run that already ended is not cancelled any more, and neither are the messages sent to it since.
export function cancelActiveFollowups(scope: { runId: number } | { sessionId: number }): { followupIds: number[], runIds: number[] } {
  const cancelled = db.transaction((tx) => {
    const runs = cancelMentionRuns(scope, tx)
    if ('runId' in scope && !runs.length) return { followupIds: [], runIds: [] }
    const turns = tx.update(schema.followups)
      .set({ status: 'failed', error: 'Cancelled', finishedAt: new Date() })
      .where(and(scoped(scope), inArray(schema.followups.status, ACTIVE_STATUSES), USER_FOLLOWUP))
      .returning({ id: schema.followups.id, runId: schema.followups.runId })
      .all()
    return { followupIds: turns.map(f => f.id), runIds: [...runs, ...turns.map(f => f.runId)] }
  })
  followupsChanged(cancelled.followupIds)
  return cancelled
}

// Answers the interrupted turns of the chat; a workflow's turn ends with its run.
export function failInterruptedFollowups(error: string): Followup[] {
  const failed = db.transaction((tx) => {
    const turns = tx.update(schema.followups)
      .set({ status: 'failed', error, finishedAt: new Date() })
      .where(eq(schema.followups.status, 'running'))
      .returning().all()
    failMentionRunsExcept(runsWithActiveTurn(tx), tx)
    return turns
  })
  followupsChanged(failed.map(f => f.id))
  return failed.filter(f => f.origin !== 'workflow')
}

export function deleteQueuedFollowup(id: number): Followup | undefined {
  const deleted = db.transaction((tx) => {
    const turn = tx.delete(schema.followups)
      .where(and(eq(schema.followups.id, id), eq(schema.followups.status, 'queued')))
      .returning().get()
    if (turn) endRunOfTurn(turn, 'cancelled', tx)
    return turn
  })
  if (deleted) {
    emitLive({ type: 'followup-removed', sessionId: deleted.sessionId, id })
    sessionChanged(deleted.sessionId)
  }
  return deleted
}

export function deleteFollowups(scope: Scope, tx: Executor = db): void {
  if ('sessionIds' in scope && !scope.sessionIds.length) return
  tx.delete(schema.followups).where(scoped(scope)).run()
}
