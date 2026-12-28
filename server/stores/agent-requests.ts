import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { db } from '#server/db'
import type { StoredAgentRequest } from '#server/db/schema'
import { continueFollowup, getFollowup } from '#server/stores/followups'
import { requireProject, updateProjectConfig } from '#server/stores/projects'
import { getRun } from '#server/stores/runs'
import { getSessionRow, requireSession, updateSession } from '#server/stores/sessions'
import { decrypt, encrypt } from '#server/utils/crypto'
import { DATABASE_ANSWERS, type AgentRequest, type RequestAnswer } from '#shared/utils/agent-requests'
import { ENV_VARS_UNREADABLE, mergeEnvVars } from '#shared/utils/env'
import type { PreviewAction } from '#shared/utils/followup'

type NewRequest = AgentRequest extends infer R ? R extends AgentRequest ? Omit<R, 'id'> : never : never

const isOpen = (request: StoredAgentRequest) => request.answer === undefined

export function openRequests(sessionId: number): AgentRequest[] {
  return requireSession(sessionId).agentRequests.filter(isOpen).map(({ runId: _run, followupId: _followup, answer: _answer, ...request }) =>
    request.kind === 'env' ? { ...request, suggested: request.suggested && readable(request.suggested) } : request)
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

// What a request is about: a second one about the same replaces the first.
function subject(request: NewRequest): string {
  if (request.kind === 'env') return request.key
  return request.kind === 'question' ? request.text : 'database'
}

export function addRequest(sessionId: number, asked: NewRequest, work: { runId: number, followupId: number | null }): void {
  const request = { ...asked, ...work, id: randomUUID() } as StoredAgentRequest
  if (request.kind === 'env' && request.suggested) request.suggested = encrypt(request.suggested)
  const kept = requireSession(sessionId).agentRequests.filter(r => !isOpen(r) || subject(r) !== subject(request))
  updateSession(sessionId, { agentRequests: [...kept, request] })
}

// Stopped work takes its answers along: without an open request, nothing would continue with them.
export function dropRequests(sessionId: number, dropped: (request: StoredAgentRequest) => boolean): void {
  const requests = getSessionRow(sessionId)?.agentRequests ?? []
  const kept = requests.filter(r => !dropped(r))
  if (kept.length < requests.length) updateSession(sessionId, { agentRequests: kept.some(isOpen) ? kept : [] })
}

export function withdrawEnvRequest(sessionId: number, key: string, withdrawnBy: string | null): void {
  storeOrContinue(sessionId, requireSession(sessionId).agentRequests.filter(r => !(isOpen(r) && r.kind === 'env' && r.key === key)), withdrawnBy)
}

function storeOrContinue(sessionId: number, requests: StoredAgentRequest[], requestedBy: string | null): void {
  const done = !requests.some(isOpen)
  updateSession(sessionId, { agentRequests: done ? [] : requests })
  if (done && requests.length) continueWithAnswers(sessionId, requests, requestedBy)
}

// All or nothing, so a second person answering the same request never overwrites the first one's answer.
export function answerRequests(sessionId: number, answers: RequestAnswer[], answeredBy: string): void {
  db.transaction(() => {
    const { projectId, agentRequests } = requireSession(sessionId)
    const given = new Map(answers.map(a => [a.id, a.value]))
    const answered = agentRequests.filter(r => isOpen(r) && given.has(r.id))
    if (answered.length < given.size) throw createError({ statusCode: 409, statusMessage: 'This is not open any more. Someone may have answered it already.' })
    if (answered.some(r => (r.kind === 'dump' || r.kind === 'database') && !DATABASE_ANSWERS.some(a => a === given.get(r.id)))) {
      throw createError({ statusCode: 400, statusMessage: 'Not an answer to a question about the database.' })
    }
    if (answered.some(r => r.kind === 'question' && /[\r\n]/.test(given.get(r.id)!))) {
      throw createError({ statusCode: 400, statusMessage: 'Enter an answer on one line.' })
    }

    const values = answered.flatMap(r => r.kind === 'env' ? [{ key: r.key, value: given.get(r.id)! }] : [])
    if (values.length) {
      const { envVars } = requireProject(projectId)
      if (!envVars) throw createError({ statusCode: 409, statusMessage: ENV_VARS_UNREADABLE })
      updateProjectConfig(projectId, { envVars: mergeEnvVars(envVars, values) })
    }
    storeOrContinue(sessionId, agentRequests.map(r => given.has(r.id) ? { ...r, answer: r.kind === 'env' ? 'saved' : given.get(r.id)! } : r), answeredBy)
  })
}

function actionFor(requests: StoredAgentRequest[]): PreviewAction | null {
  const answers = requests.filter(r => r.kind === 'dump' || r.kind === 'database').map(r => r.answer)
  if (answers.includes('save')) return 'save'
  if (answers.includes('uploaded')) return 'rebuild'
  // The containers take new values only when they start.
  return requests.some(r => r.kind === 'env') ? 'restart' : null
}

export const ANSWERED = 'The user answered what you asked with knecht-ask:'

const DATABASE_ANSWER_TEXT: Record<string, string> = {
  create: 'Create a new site.',
  save: 'Saved. Every new session starts with a copy of it.',
  uploaded: 'They uploaded a dump. It is the database of the preview now.',
}

function answerLine(request: StoredAgentRequest): string {
  if (request.kind === 'env') return `- ${request.key}: it is an env variable of the project now, and set in the preview.`
  return `- ${request.text}\n  Their answer: ${request.kind === 'question' ? request.answer : DATABASE_ANSWER_TEXT[request.answer!]}`
}

function continueWithAnswers(sessionId: number, requests: StoredAgentRequest[], requestedBy: string | null): void {
  const { runId, followupId } = requests.at(-1)!
  const asking = followupId === null ? undefined : getFollowup(followupId)
  continueFollowup({
    sessionId,
    runId,
    prompt: `${ANSWERED}\n${requests.map(answerLine).join('\n')}`,
    model: asking?.model,
    requestedBy: asking?.requestedBy ?? requestedBy,
    objectId: asking ? asking.objectId : getRun(runId)?.objectId,
    replyTo: asking?.replyTo,
    origin: 'agent',
    previewAction: actionFor(requests),
  })
}
