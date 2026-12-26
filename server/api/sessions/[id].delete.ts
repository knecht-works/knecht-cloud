import { deleteEnv } from '#server/daemon/envs'
import { cancelFollowupWork } from '#server/daemon/followups'
import { cancelRun } from '#server/daemon/runner'
import { deleteSessionRows } from '#server/utils/session-delete'
import { getSessionRow } from '#server/stores/sessions'
import { listSessionRunIds } from '#server/stores/runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  const id = requireIntParam(event)
  if (!getSessionRow(id)) {
    return { ok: true }
  }

  // Abort before deleting rows, or the runner races the delete and recreates
  // the sandbox for a row that no longer exists.
  for (const runId of listSessionRunIds(id)) cancelRun(runId)
  cancelFollowupWork({ sessionId: id })
  deleteSessionRows(id)

  // Not awaited: a cancelled boot winds down first, and the session is gone for the dashboard already.
  deleteEnv(id).catch(e => console.error(`[sessions] tearing down deleted session ${id} failed (the GC picks up the rest):`, e))
  return { ok: true }
})
