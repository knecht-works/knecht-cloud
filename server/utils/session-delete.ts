import type { Step } from '#shared/utils/workflow'
import { liveTopics } from '#shared/utils/live-topics'
import { runRolledBack } from '#shared/utils/run'
import { emitTopics } from '#server/utils/live'
import { removeAttachments } from '#server/utils/attachments'
import { deleteSession } from '#server/stores/sessions'
import { deleteRun, listSessionRunIds } from '#server/stores/runs'
import { deleteRunSteps } from '#server/stores/run-steps'
import { listFollowupIds, deleteFollowups } from '#server/stores/followups'
import { deleteAgentItems } from '#server/stores/agent-items'
import { deleteSessionObjectRows, sessionHasObjects } from '#server/stores/session-objects'

// Cancelling the boot of a session that had nothing yet leaves nothing behind, not a session without a checkout.
export function onlyCancelledBoot(sessionId: number, runId: number, steps: Step[] | null): boolean {
  return runRolledBack({ status: 'cancelled', steps })
    && listSessionRunIds(sessionId).every(id => id === runId)
    && !listFollowupIds({ sessionId }).length
    && !sessionHasObjects(sessionId)
}

// FKs are declarative only (PRAGMA foreign_keys off): clean up explicitly.
export function deleteSessionRows(id: number): void {
  const runIds = listSessionRunIds(id)
  deleteRunSteps(runIds)
  const followupIds = listFollowupIds({ sessionId: id })
  removeAttachments(followupIds)
  deleteAgentItems({ sessionIds: [id] })
  deleteFollowups({ sessionId: id })
  for (const runId of runIds) deleteRun(runId)
  deleteSessionObjectRows(id)
  deleteSession(id)
  emitTopics(liveTopics.runs)
}
