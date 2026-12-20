import type { Project, Session, SessionObjectRow } from '#server/db/schema'
import type { IntegrationId, ObjectKind } from '#shared/utils/integrations'
import { getIntegration } from '#server/integrations'
import { dashboardOrigin } from '#server/utils/origin'
import { linkAgentImages } from '#shared/utils/agent-images'
import { sessionWorkspacePath } from '#shared/utils/routes'
import { getSessionRow, findBranchSession, createSession, requireSession, sessionChanged, updateSession } from '#server/stores/sessions'
import { findObjectRow, getObjectRow, insertObjectRow, listSessionObjectRows, updateObjectRow } from '#server/stores/session-objects'
import { latestSessionPrUrl, sessionHasActiveRun } from '#server/stores/runs'
import { sessionHasActiveFollowup } from '#server/stores/followups'
import { stopEnv } from '#server/daemon/envs'

export interface SessionObject {
  integration: IntegrationId
  kind: ObjectKind
  key: string
  url?: string
  title?: string
}

function toSessionObject(row: SessionObjectRow): SessionObject {
  return {
    integration: row.integration,
    kind: row.kind,
    key: row.key,
    url: row.url ?? undefined,
    title: row.title ?? undefined,
  }
}

export function sessionObjects(sessionId: number): SessionObject[] {
  return listSessionObjectRows(sessionId).map(toSessionObject)
}

export function sessionObjectsWithIds(sessionId: number): { id: number, object: SessionObject }[] {
  return listSessionObjectRows(sessionId).map(row => ({ id: row.id, object: toSessionObject(row) }))
}

// The object work without one of its own talks to: the ticket if there is one, else the first attached.
export function primaryObject(sessionId: number): SessionObject | null {
  const [row] = listSessionObjectRows(sessionId)
  return row ? toSessionObject(row) : null
}

// Work answers where it came from: the object that caused it, else the session's primary object.
export function workObject(sessionId: number, objectId: number | null | undefined): SessionObject | null {
  const row = objectId ? getObjectRow(objectId) : undefined
  return row ? toSessionObject(row) : primaryObject(sessionId)
}

export function describeObject(object: SessionObject): string {
  return getIntegration(object.integration).objects.describe(object)
}

// One conversation spans work from every object of the session, so each turn says which one this task comes from.
export function taskBriefing(sessionId: number, objectId: number | null | undefined, askedBy: string | null | undefined, fromDashboard = false): string {
  const objects = sessionObjects(sessionId)
  const origin = workObject(sessionId, objectId)
  if (!origin) return ''
  if (fromDashboard) {
    const target = objects.length > 1 ? ' knecht-reply and knecht-label then need --on <KEY> for the object the task means.' : ''
    return `This session holds ${objects.map(describeObject).join(', ')}. ${askedBy ?? 'A user'} asked this in the Knecht dashboard: answer in your final message, and post on an object only when the task asks you to.${target}\n\n`
  }
  const source = `This task comes from ${describeObject(origin)}${askedBy ? `, asked by ${askedBy}` : ''}.`
  const others = objects.length > 1 ? ' To act on another of them, pass --on <KEY> to knecht-reply, knecht-label or knecht-status.' : ''
  return `This session holds ${objects.map(describeObject).join(', ')}. ${source}${others}\n\n`
}

export interface ResolvedSession {
  session: Session
  objectId: number | null
}

// An event finds its session through anything attached to it: the object itself, or for a pull
// request the session working on its head branch. `branch` and `base` seed the checkout on creation only.
export function resolveObjectSession(project: Project, object: SessionObject | null, branch: string | null, base: string | null = null): ResolvedSession {
  if (object) {
    const row = findObjectRow(project.id, object)
    if (row) {
      if ((object.title && object.title !== row.title) || (object.url && object.url !== row.url)) {
        updateObjectRow(row.id, { title: object.title ?? row.title, url: object.url ?? row.url })
        sessionChanged(row.sessionId)
      }
      return { session: requireSession(row.sessionId), objectId: row.id }
    }
    const working = object.kind === 'pull_request' && branch ? findBranchSession(project, branch) : undefined
    if (working) return { session: working, objectId: attachObject(working, object).id }
  }
  const baseBranch = base ?? project.defaultBranch
  const session = createSession({ projectId: project.id, branch: branch ?? baseBranch, baseBranch })
  return { session, objectId: object ? attachObject(session, object).id : null }
}

// Never opens a session and attaches nothing: a pull request that is closed by now must not reopen the session on its branch.
export function existingObjectSession(project: Project, object: SessionObject | null, branch: string | null): ResolvedSession | null {
  const row = object && findObjectRow(project.id, object)
  if (row) return { session: requireSession(row.sessionId), objectId: row.id }
  const working = object?.kind === 'pull_request' && branch ? findBranchSession(project, branch) : undefined
  return working ? { session: working, objectId: null } : null
}

export function resolveSession(project: Project, object: SessionObject | null, branch: string | null): Session {
  return resolveObjectSession(project, object, branch).session
}

// An object already attached elsewhere stays there: the first session to claim it keeps it.
export function attachObject(session: Session, object: SessionObject): SessionObjectRow {
  const existing = findObjectRow(session.projectId, object)
  if (existing) return existing
  const row = insertObjectRow(session.id, session.projectId, object)
  if (session.status === 'closed') reopenSession(session)
  else sessionChanged(session.id)
  return row
}

// Work someone starts brings any session back, even one whose objects are all closed.
export function reopenSession(session: Session): void {
  if (session.status === 'closed') updateSession(session.id, { status: 'open', closedAt: null })
}

// A PR opened from a session belongs to its work; the webhook of the PR then finds this session.
export function attachPullRequest(session: Session, project: Project, pr: { number: number, url: string }, title: string): void {
  attachObject(session, { integration: project.repoProvider, kind: 'pull_request', key: String(pr.number), url: pr.url, title })
}

// A session is closed once all of its objects are.
export function syncObjectStatus(projectId: number, object: SessionObject, status: 'open' | 'closed'): Session | undefined {
  const row = findObjectRow(projectId, object)
  if (!row) return undefined
  if (row.status !== status) updateObjectRow(row.id, { status })
  const session = requireSession(row.sessionId)
  const next = listSessionObjectRows(session.id).some(r => r.status === 'open') ? 'open' : 'closed'
  if (session.status === next) return session
  updateSession(session.id, { status: next, closedAt: next === 'closed' ? new Date() : null })
  return requireSession(session.id)
}

// A session without objects has nothing to mirror, so it stays open until someone closes it by hand.
export function setObjectlessSessionStatus(session: Session, status: 'open' | 'closed'): boolean {
  if (listSessionObjectRows(session.id).length) return false
  if (session.status !== status) updateSession(session.id, { status, closedAt: status === 'closed' ? new Date() : null })
  return true
}

// Besides sessions without objects, one that work brought back after all its objects closed is closed by hand.
export function markSessionDone(session: Session): boolean {
  if (listSessionObjectRows(session.id).some(r => r.status === 'open')) return false
  if (session.status !== 'closed') updateSession(session.id, { status: 'closed', closedAt: new Date() })
  stopEnvIfDone(session.id)
  return true
}

// Called when a session closes and when an unattended run in it ends: whichever comes last stops the env.
// Work started by hand, a run or a follow-up, leaves it to the idle stop: someone is still in the session.
export function stopEnvIfDone(sessionId: number): void {
  if (getSessionRow(sessionId)?.status === 'closed') stopUnusedEnv(sessionId)
}

// Nobody waits on an unattended run's env; a visit to its preview wakes it again.
export function stopUnattendedEnv(session: Session): void {
  if (!listSessionObjectRows(session.id).length) stopUnusedEnv(session.id)
}

// A cancel puts the env back where it was, so a session that had none before the run stops again.
export function stopCancelledEnv(before: Session): void {
  if (before.envState === 'down') stopUnusedEnv(before.id)
}

function stopUnusedEnv(sessionId: number): void {
  if (requireSession(sessionId).envState === 'up' && !sessionHasActiveWork(sessionId)) {
    void stopEnv(sessionId).catch(e => console.error(`[envs] stopping the env of session ${sessionId} failed:`, e))
  }
}

export function sessionHasActiveWork(sessionId: number): boolean {
  return sessionHasActiveRun(sessionId) || sessionHasActiveFollowup(sessionId)
}

export function withSessionLinks(text: string, sessionId: number, target: SessionObject): string {
  const session = getSessionRow(sessionId)
  if (!session) return text
  text = linkAgentImages(text, file => `${sessionUrl(session)}&image=${file}`)
  const links: string[] = []
  const footer = sessionFooterLink(session)
  if (footer) links.push(footer)
  if (target.kind !== 'pull_request') {
    const prUrl = latestSessionPrUrl(sessionId)
    if (prUrl) links.push(`**PR:** ${prUrl}`)
  }
  if (!links.length) return text
  return `${text.trim()}\n\n---\n${links.join(' · ')}`
}

export function withSessionFooter(body: string, sessionId: number): string {
  const session = getSessionRow(sessionId)
  const footer = session && sessionFooterLink(session)
  if (!footer) return body
  return body.trim() ? `${body.trim()}\n\n---\n${footer}` : footer
}

// A preview session has pages to test, and the agent links the ones that matter itself.
function sessionFooterLink(session: Session): string | null {
  return session.tier === 'code' && dashboardOrigin() ? `**Session:** ${sessionUrl(session)}` : null
}

function sessionUrl(session: Session): string {
  return `${dashboardOrigin()}${sessionWorkspacePath(session.projectId, session.id)}`
}

const agentReplies = new Map<number, number>()

export function recordAgentReply(sessionId: number): void {
  agentReplies.set(sessionId, Date.now())
}

export function agentRepliedSince(sessionId: number, since: Date): boolean {
  return (agentReplies.get(sessionId) ?? 0) >= since.getTime()
}
