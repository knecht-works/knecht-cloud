import { createError } from 'h3'
import { db } from '#server/db'
import type { StoredEnvRequest } from '#server/db/schema'
import { continueFollowup, getFollowup, queuedAgentFollowup, setQueuedPreviewAction } from '#server/stores/followups'
import { requireProject, updateProjectConfig } from '#server/stores/projects'
import { getRun } from '#server/stores/runs'
import { getSessionRow, requireSession, updateSession } from '#server/stores/sessions'
import { ENV_VARS_UNREADABLE, mergeEnvVars, type EnvRequest, type EnvVar } from '#shared/utils/env'

export function openEnvRequests(sessionId: number): EnvRequest[] {
  return requireSession(sessionId).envRequests.map(({ key, reason }) => ({ key, reason }))
}

export function requestEnvValue(sessionId: number, request: StoredEnvRequest): void {
  const { envRequests } = requireSession(sessionId)
  const asked = envRequests.some(r => r.key === request.key)
  updateSession(sessionId, { envRequests: asked ? envRequests.map(r => r.key === request.key ? request : r) : [...envRequests, request] })
}

export function dropEnvRequests(sessionId: number, dropped: (request: StoredEnvRequest) => boolean): void {
  const envRequests = getSessionRow(sessionId)?.envRequests ?? []
  const kept = envRequests.filter(r => !dropped(r))
  if (kept.length < envRequests.length) updateSession(sessionId, { envRequests: kept })
}

// All or nothing, so a second person answering the same request never overwrites the first one's value.
export function answerEnvRequests(sessionId: number, values: EnvVar[], answeredBy: string): void {
  db.transaction(() => {
    const { projectId, envRequests } = requireSession(sessionId)
    const answered = envRequests.filter(r => values.some(v => v.key === r.key))
    const unasked = values.filter(v => !answered.some(r => r.key === v.key)).map(v => v.key)
    if (unasked.length) {
      throw createError({ statusCode: 409, statusMessage: `${unasked.join(', ')} is not needed any more. Someone may have filled it in already.` })
    }
    const { envVars } = requireProject(projectId)
    if (!envVars) throw createError({ statusCode: 409, statusMessage: ENV_VARS_UNREADABLE })

    updateProjectConfig(projectId, { envVars: mergeEnvVars(envVars, values) })
    const open = envRequests.filter(r => !answered.includes(r))
    updateSession(sessionId, { envRequests: open })
    if (!open.length) continueWithValues(sessionId, answered.at(-1)!, answeredBy)
  })
}

function continueWithValues(sessionId: number, { runId, followupId }: StoredEnvRequest, answeredBy: string): void {
  const queued = queuedAgentFollowup({ sessionId })
  if (queued) {
    // A rebuild boots from scratch and takes the new values anyway.
    if (queued.previewAction !== 'rebuild') setQueuedPreviewAction(queued.id, 'env')
    return
  }
  const asking = followupId === null ? undefined : getFollowup(followupId)
  continueFollowup({
    sessionId,
    runId,
    prompt: '',
    model: asking?.model,
    requestedBy: asking?.requestedBy ?? answeredBy,
    objectId: asking ? asking.objectId : getRun(runId)?.objectId,
    replyTo: asking?.replyTo,
    origin: 'agent',
    previewAction: 'env',
  })
}
