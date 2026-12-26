import { requireProject } from '#server/stores/projects'
import { requireSessionAction } from '#server/utils/session-actions'
import { queueSessionRun } from '#server/utils/session-runs'
import { defineEventHandler } from 'h3'
import { requireIntParam } from '#server/utils/http'

export default defineEventHandler((event) => {
  const { session } = requireSessionAction(requireIntParam(event), 'startPreview')
  return queueSessionRun(requireProject(session.projectId), session, true)
})
