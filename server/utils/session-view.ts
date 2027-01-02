import { createError } from 'h3'
import type { SessionObjectRow } from '#server/db/schema'
import { archiveExpiresAt, envTransition } from '#server/daemon/envs'
import { needsAnswer, openRequests } from '#server/stores/agent-requests'
import { listRunsOfSessions } from '#server/stores/runs'
import { listObjectRowsOfSessions } from '#server/stores/session-objects'
import { getSessionViewRow, listSessionViewRows, type SessionViewRow } from '#server/stores/sessions'
import { hasPreviewTarget } from '#server/utils/preview-target'
import { previewStates, sessionFacts, workStates } from '#server/utils/session-actions'
import { currentRun, runKind, type WorkState } from '#shared/utils/run'
import { sessionActions, type PreviewState } from '#shared/utils/session'
import { flattenSteps, type Step } from '#shared/utils/workflow'

type RunRow = ReturnType<typeof listRunsOfSessions>[number]

function objectView(o: SessionObjectRow) {
  return { integration: o.integration, kind: o.kind, key: o.key, title: o.title, url: o.url, closed: o.status === 'closed' }
}

function runView(row: RunRow) {
  const { steps, sessionId: _sessionId, ...run } = row
  return { ...run, kind: runKind(row), freshContext: startsFresh(steps) }
}

function startsFresh(steps: Step[] | null): boolean {
  return flattenSteps(steps ?? []).some(s => s.type === 'ai' && s.freshContext)
}

function baseView({ session, project, lastActivityAt }: SessionViewRow, runs: RunRow[], current: RunRow, workState: WorkState, preview: PreviewState, objects: SessionObjectRow[]) {
  return {
    id: session.id,
    projectId: session.projectId,
    project: project.fullName,
    status: session.status,
    needsAnswer: needsAnswer(session),
    envState: session.envState,
    envTransition: envTransition(session.id),
    preview,
    hasPreviewTarget: hasPreviewTarget(session, project),
    previewHosts: session.previewHosts,
    lastActivityAt,
    // Primary first.
    objects: objects.map(objectView),
    currentRunId: current.id,
    workState,
    // Newest first.
    runs: runs.map(runView),
  }
}

export function listSessionViews(projectId: number | undefined, limit: number) {
  const rows = listSessionViewRows(projectId, limit)
  const ids = rows.map(r => r.session.id)
  const runs = Map.groupBy(listRunsOfSessions(ids), r => r.sessionId)
  const objects = Map.groupBy(listObjectRowsOfSessions(ids), o => o.sessionId)
  const shown = rows.flatMap((row) => {
    const own = runs.get(row.session.id) ?? []
    const current = currentRun(own)
    return current ? [{ row, session: row.session, own, current }] : []
  })
  const states = workStates(shown.map(s => s.current))
  const stated = shown.map(s => ({ ...s, state: states.get(s.current.id)! }))
  const previews = previewStates(stated)
  return stated.map(({ row, session, own, current, state }) =>
    baseView(row, own, current, state, previews.get(session.id)!, objects.get(session.id) ?? []))
}

export function requireSessionView(id: number) {
  const row = getSessionViewRow(id)
  const runs = listRunsOfSessions([id])
  const current = currentRun(runs)
  if (!row || !current) throw createError({ statusCode: 404, statusMessage: 'Session not found' })
  const facts = sessionFacts(row.session, current)
  return {
    ...baseView(row, runs, current, facts.currentRun.state, facts.preview, listObjectRowsOfSessions([id])),
    ...sessionActions(facts),
    requests: openRequests(id),
    archiveExpiresAt: archiveExpiresAt(id),
  }
}
