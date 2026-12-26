import { join } from 'node:path'
import type { Followup, Project, Run, Session } from '#server/db/schema'
import { compactAgentSession, handoverPreamble, notesPreamble, runFollowupPrompt } from '#server/workflows/actions/ai'
import type { ActionRuntime } from '#server/workflows/actions'
import { ddevStartAction } from '#server/workflows/actions/ddev-start'
import { createContext } from '#server/workflows/context'
import { getIntegration } from '#server/integrations'
import { handBackObject, takeObject } from '#server/integrations/assignee'
import { sessionCheckoutDir } from '#server/utils/storage'
import { agentRepliedSince, reopenSession, taskBriefing, workObject, withSessionLinks } from '#server/utils/sessions'
import { brokenPreviewLinks, withoutLinks } from '#server/utils/preview-links'
import { transcriptSink } from '#server/utils/agent-items'
import { notice } from '#server/daemon/agent'
import { currentBranch } from '#server/daemon/git'
import { reviveEnv } from '#server/daemon/envs'
import { sessionSandbox } from '#server/daemon/session-sandbox'
import { COMPACT_COMMAND } from '#shared/utils/followup'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { matchCommand, referencedSkills, skillHint } from '#shared/utils/agent-config'
import { followupAttachmentsDir, SANDBOX_ATTACHMENTS_DIR, removeAttachments, sandboxAttachmentPath } from '#server/utils/attachments'
import { getProject } from '#server/stores/projects'
import { getSessionRow, isBaseBranch, requireSession, touchSessionPreview, updateSession } from '#server/stores/sessions'
import { appendRunLog, getRun, latestWorkflowRun, runLogBytes, updateRun } from '#server/stores/runs'
import { createRunStep, updateRunStep } from '#server/stores/run-steps'
import { answersThread, cancelActiveFollowups, claimQueuedFollowup, deleteQueuedFollowup, failInterruptedFollowups, finishRunningFollowup, queuedAgentFollowup } from '#server/stores/followups'

const controllers = new Map<number, AbortController>()

export async function startFollowup(followupId: number): Promise<void> {
  const followup = claimQueuedFollowup(followupId)
  if (!followup) return
  const controller = new AbortController()
  controllers.set(followupId, controller)
  try {
    await runTurn(followup, controller.signal)
  }
  catch (e) {
    finishRunningFollowup(followupId, 'failed', (e as Error).message)
  }
  finally {
    controllers.delete(followupId)
  }
}

async function runTurn(followup: Followup, signal: AbortSignal): Promise<void> {
  const session = getSessionRow(followup.sessionId)
  const run = getRun(followup.runId)
  const project = session && getProject(session.projectId)
  if (!session || !run || !project) throw new Error('Session or project no longer exists')

  reopenSession(session)
  touchSessionPreview(session.id)
  if (answersThread(followup)) await takeObject(session, run.id, project, turnLog(followup))
  let reply: string | null
  try {
    reply = await execFollowup(followup, session, run, project, signal)
    signal.throwIfAborted()
    finishRunningFollowup(followup.id, 'success')
  }
  catch (e) {
    const { message } = e as Error
    finishRunningFollowup(followup.id, signal.aborted ? 'cancelled' : 'failed', message)
    reply = signal.aborted ? null : failureReply(message)
  }
  touchSessionPreview(session.id)
  await endTurn(followup, reply)
}

function turnLog(followup: Followup): (text: string) => void {
  return text => transcriptSink(followup.sessionId, followup.id).item(notice(text.trim()))
}

function failureReply(message: string): string {
  return `I could not finish this: ${message}`
}

async function endTurn(followup: Followup, reply: string | null): Promise<void> {
  if (reply !== null) await postMentionReply(followup, reply)
  // A dashboard turn never takes the ticket, but a run that ended during it left the hand-back to this turn.
  await handBackObject(followup.runId, answersThread(followup) ? turnLog(followup) : () => {})
}

export function recoverFollowups(error: string): void {
  for (const followup of failInterruptedFollowups(error)) {
    endTurn(followup, failureReply(error)).catch(e => console.error(`[followups] ending the interrupted follow-up ${followup.id} failed:`, e))
  }
}

async function execFollowup(followup: Followup, session: Session, run: Run, project: Project, signal: AbortSignal): Promise<string> {
  // A follow-up has no log segment: everything it produces is a transcript item.
  const sink = transcriptSink(session.id, followup.id)
  const log = (text: string) => {
    if (text.trim()) sink.item(notice(text.trim()))
  }
  // Only the restore notices: a reboot's ddev output would flood the transcript.
  await reviveEnv(session.id, session.envState === 'archived' ? log : undefined, { signal })

  const rt: ActionRuntime = {
    runId: run.id,
    sessionId: session.id,
    project,
    checkoutDir: sessionCheckoutDir(session.id),
    ctx: createContext(run.id, project, run.inputs ?? {}),
    log,
    signal,
    sandbox: sessionSandbox(session.id, () => {}, signal),
  }

  if (followup.prompt === COMPACT_COMMAND) return compactAgentSession(rt, sink, followup.model)
  if (followup.attachments.length) await stageAttachments(rt, followup)
  const boot = followup.origin === 'agent' ? await bootPreview(rt, sink, followup) : null
  const catalog = sessionAgentCatalog(session.id)
  const hint = skillHint(referencedSkills(followup.prompt, catalog.skills.map(s => s.name)))
  const command = boot === null ? matchCommand(catalog, followup.prompt) : null
  const reply = command
    ? await runFollowupPrompt(rt, followup.prompt, sink, followup.model, { command, syntheticContext: followupContext(followup, session, hint) })
    : await runFollowupPrompt(rt, boot === null ? followupMessage(followup, session, hint) : continueMessage(followup, session, boot), sink, followup.model)
  if (session.agentHandover || session.agentNotes) {
    updateSession(session.id, { agentHandover: null, agentNotes: null })
  }
  await syncSessionBranch(session.id, run.id, rt)
  return reply
}

async function postMentionReply(followup: Followup, text: string): Promise<void> {
  const session = getSessionRow(followup.sessionId)
  const project = session && getProject(session.projectId)
  const object = session && answersThread(followup) ? workObject(session.id, followup.objectId) : null
  if (!session || !project || !object) return
  if (agentRepliedSince(session.id, followup.startedAt ?? followup.createdAt)) return
  // The agent asked for a preview: the turn after the boot answers the thread.
  if (queuedAgentFollowup({ runId: followup.runId })) return
  try {
    const broken = await brokenPreviewLinks(session, text)
    if (broken.length) {
      transcriptSink(session.id, followup.id).item(notice(`Removed links from the reply that do not lead to a working page: ${broken.map(b => `${b.url} (${b.reason})`).join(', ')}`))
    }
    await getIntegration(object.integration).capabilities.comment(project, object, withSessionLinks(withoutLinks(text, broken), session.id, object), followup.replyTo)
  }
  catch (e) {
    transcriptSink(session.id, followup.id).item(notice(`Could not post the reply on the thread: ${(e as Error).message}`))
  }
}

// The session log shows the boot like any other: as a step of the run the log streams.
async function bootPreview(rt: ActionRuntime, sink: ReturnType<typeof transcriptSink>, followup: Followup): Promise<string | undefined> {
  const logRun = latestWorkflowRun(followup.sessionId) ?? getRun(followup.runId)!
  const rowId = createRunStep({
    runId: logRun.id,
    stepIndex: logRun.steps?.length ?? 0,
    stepId: `agent-preview-${followup.id}`,
    type: 'ddev-start',
    origin: 'followup',
    params: {},
    logStart: runLogBytes(logRun.id),
    startedAt: new Date(),
  })
  const status = (text: string, state: 'in_progress' | 'completed' | 'failed', output: string | null = null) =>
    sink.item({ key: 'boot-preview', type: 'tool', kind: 'preview', text, status: state, output })
  status('Booting the preview', 'in_progress')
  try {
    await ddevStartAction.run({ type: 'ddev-start' }, { ...rt, log: text => appendRunLog(logRun.id, text) })
    updateRunStep(rowId, { status: 'success', finishedAt: new Date() })
    status('Booted the preview', 'completed')
    return undefined
  }
  catch (e) {
    const message = (e as Error).message
    updateRunStep(rowId, { status: rt.signal.aborted ? 'cancelled' : 'failed', error: message, finishedAt: new Date() })
    status('The preview did not boot', 'failed', message)
    if (rt.signal.aborted) throw e
    return message
  }
}

function continueMessage(followup: Followup, session: Session, bootError: string | undefined): string {
  const thread = taskBriefing(session.id, followup.objectId, followup.requestedBy, !followup.replyTo)
  const booted = bootError === undefined
    ? 'Knecht booted the preview you asked for with knecht-preview. Continue the task you were working on.'
    : `The preview you asked for with knecht-preview did not boot: ${bootError}\nContinue the task without it and say that the preview is missing.`
  const next = followup.prompt ? `\n\nWhat you wanted to do with it: ${followup.prompt}` : ''
  return `${thread}${booted}${next}`
}

// docker cp needs the target directory; ensureUp ran already, so the container is there.
async function stageAttachments(rt: ActionRuntime, followup: Followup): Promise<void> {
  await rt.sandbox.ensureUp()
  await rt.sandbox.stream(['mkdir', '-p', `${SANDBOX_ATTACHMENTS_DIR}/${followup.id}`])
  for (const a of followup.attachments) {
    await rt.sandbox.copyIn(join(followupAttachmentsDir(followup.id), a.name), sandboxAttachmentPath(followup.id, a.name))
  }
}

const FOLLOWUP_PUBLISH = 'Publishing: if this session already has an open pull request, commit your changes (in logical chunks with proper messages) and push when you are done; never open a second PR. Otherwise leave your changes in the working tree for review in the preview, unless the request above asks you to commit, push or open a PR.'

function followupAttachmentsText(followup: Followup): string {
  return followup.attachments.length
    ? `\n\nThe user attached these files; they are in the sandbox, read them as needed:\n${followup.attachments.map(a => `- ${sandboxAttachmentPath(followup.id, a.name)} (${a.type || 'unknown type'}, ${Math.max(1, Math.round(a.size / 1024))} KB)`).join('\n')}`
    : ''
}

function followupPreamble(followup: Followup, session: Session): string {
  const thread = taskBriefing(session.id, followup.objectId, followup.requestedBy, followup.origin === 'dashboard')
  const handover = session.agentHandover ? handoverPreamble(session.agentHandover) : ''
  const notes = session.agentNotes ? notesPreamble(session.agentNotes) : ''
  const codeOnly = session.tier === 'code' ? 'This is a code session (no database, no running site).\n\n' : ''
  return `${handover}${notes}${thread}${codeOnly}`
}

// Sent as synthetic context before a native /command so Knecht's guidance does not pollute $ARGUMENTS.
function followupContext(followup: Followup, session: Session, hint: string): string {
  return `${followupPreamble(followup, session)}${FOLLOWUP_PUBLISH}${followupAttachmentsText(followup)}${hint ? `\n\n${hint}` : ''}`.trim()
}

// Without the header the agent reads a follow-up as an output-contract correction and does nothing.
function followupMessage(followup: Followup, session: Session, hint: string): string {
  return `${followupPreamble(followup, session)}A user sent this follow-up request. It is a new instruction, not a schema correction: act on it now. Any earlier output contract does not apply to this message.\n\n${followup.prompt}${followupAttachmentsText(followup)}${hint ? `\n\n${hint}` : ''}\n\n${FOLLOWUP_PUBLISH}`
}

async function syncSessionBranch(sessionId: number, runId: number, rt: ActionRuntime): Promise<void> {
  try {
    const branch = await currentBranch(rt.sandbox)
    // 'HEAD' is a detached checkout, not a branch name.
    if (!isBaseBranch(branch, requireSession(sessionId), rt.project) && branch !== 'HEAD') {
      updateSession(sessionId, { branch })
      updateRun(runId, { branch })
    }
  }
  catch {
    // No checkout, no sync.
  }
}

// Answers whether there was anything to cancel. Only turns it cancelled are aborted, whatever else the session runs goes on.
export function cancelFollowupWork(scope: { sessionId: number } | { runId: number }): boolean {
  const { followupIds, runIds } = cancelActiveFollowups(scope)
  const executing = followupIds.flatMap(id => controllers.get(id) ?? [])
  for (const controller of executing) controller.abort()
  const runId = runIds.at(-1)
  if (runId === undefined) return false
  // An aborted turn hands the ticket back once it has wound down.
  if (!executing.length) void handBackObject(runId, () => {})
  return true
}

export function removeQueuedFollowup(id: number): boolean {
  const removed = deleteQueuedFollowup(id)
  if (!removed) return false
  removeAttachments([id])
  void handBackObject(removed.runId, () => {})
  return true
}
