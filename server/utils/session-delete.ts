import { liveTopics } from '#shared/utils/live-topics'
import { emitTopics } from '#server/utils/live'
import { removeAttachments } from '#server/utils/attachments'
import { deleteSession } from '#server/stores/sessions'
import { deleteRun, listSessionRunIds } from '#server/stores/runs'
import { deleteRunSteps } from '#server/stores/run-steps'
import { listFollowupIds, deleteFollowups } from '#server/stores/followups'
import { deleteAgentItems } from '#server/stores/agent-items'
import { deleteSessionObjectRows } from '#server/stores/session-objects'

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
