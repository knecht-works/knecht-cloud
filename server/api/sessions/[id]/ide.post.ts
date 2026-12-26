import { ideMountMissing, ideStaged, startRunIde } from '#server/daemon/ide'
import { rebootEnv, reviveEnv } from '#server/daemon/envs'
import { requireSessionAction } from '#server/utils/session-actions'
import { sessionHasActiveWork } from '#server/stores/sessions'
import { defineEventHandler, createError, getRequestURL } from 'h3'
import { requireIntParam } from '#server/utils/http'
import { previewHostname } from '#shared/utils/preview-host'

export default defineEventHandler(async (event) => {
  const sessionId = requireSessionAction(requireIntParam(event), 'ide').session.id

  await reviveEnv(sessionId).catch((e: Error) => {
    throw createError({ statusCode: 409, statusMessage: e.message })
  })

  // Envs booted before the IDE download finished lack the mount. Not while
  // work is executing: recreating the web container would kill it.
  if (ideStaged() && await ideMountMissing(sessionId)) {
    if (sessionHasActiveWork(sessionId)) {
      throw createError({
        statusCode: 409,
        statusMessage: 'The environment needs a quick restart to add the IDE. Wait for the current run or follow-up to finish, then try again.',
      })
    }
    await rebootEnv(sessionId)
  }

  await startRunIde(sessionId)

  const url = getRequestURL(event)
  return { url: `${url.protocol}//${previewHostname(sessionId, url.host, 'ide')}` }
})
