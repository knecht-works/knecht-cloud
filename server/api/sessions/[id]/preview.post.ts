import { requireProject } from '#server/stores/projects'
import { requireSession } from '#server/stores/sessions'
import { requireSessionAction } from '#server/utils/session-actions'
import { queueSessionRun } from '#server/utils/session-runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const session = requireSession(requireSessionAction(requireIntParam(event), 'startPreview').sessionId)
  return queueSessionRun(requireProject(session.projectId), session, true)
})
