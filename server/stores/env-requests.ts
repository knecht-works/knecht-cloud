import { createError } from 'h3'
import { db } from '#server/db'
import type { Project, StoredEnvRequest } from '#server/db/schema'
import { continueFollowup, getFollowup, queuedAgentFollowup, setQueuedPreviewAction } from '#server/stores/followups'
import { hasUnheardAnswer, requireProject, setupQuestions, updateProjectConfig } from '#server/stores/projects'
import { getRun } from '#server/stores/runs'
import { getSessionRow, requireSession, updateSession } from '#server/stores/sessions'
import { decrypt, encrypt } from '#server/utils/crypto'
import { ENV_VARS_UNREADABLE, mergeEnvVars, type EnvRequest, type EnvVar } from '#shared/utils/env'

export function openEnvRequests(sessionId: number): EnvRequest[] {
  return requireSession(sessionId).envRequests.map(({ key, reason, suggested }) => ({ key, reason, suggested: suggested && readable(suggested) }))
}

// Stored under another NUXT_SESSION_PASSWORD: the user still sees the request, with an empty field.
function readable(suggested: string): string | undefined {
  try {
    return decrypt(suggested)
  }
  catch {
    return undefined
  }
}

export function requestEnvValue(sessionId: number, { suggested, ...asking }: StoredEnvRequest): void {
  const request = { ...asking, ...(suggested && { suggested: encrypt(suggested) }) }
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
    const project = requireProject(projectId)
    const last = answered.at(-1)!
    if (!open.length && !setupQuestions(project, sessionId).open.length) {
      continueWithValues(project, sessionId, last, answeredBy, hasUnheardAnswer(project, sessionId, last.followupId) ? null : 'env')
    }
  })
}

function continueWithValues(project: Project, sessionId: number, { runId, followupId }: StoredEnvRequest, answeredBy: string, previewAction: 'env' | null): void {
  const queued = queuedAgentFollowup({ sessionId })
  if (queued) {
    // A rebuild boots from scratch and takes the new values anyway. In a turn without a boot, the agent starts one itself.
    if (queued.previewAction && queued.previewAction !== 'rebuild') setQueuedPreviewAction(queued.id, 'env')
    return
  }
  const asking = followupId === null ? undefined : getFollowup(followupId)
  continueFollowup({
    sessionId,
    runId,
    // In a setup, a prompt says that the turn works on a task of the user, which goes on after the boot.
    prompt: project.setup?.sessionId === sessionId ? asking?.prompt ?? '' : '',
    model: asking?.model,
    requestedBy: asking?.requestedBy ?? answeredBy,
    objectId: asking ? asking.objectId : getRun(runId)?.objectId,
    replyTo: asking?.replyTo,
    origin: 'agent',
    previewAction,
  })
}
