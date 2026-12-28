import { join } from 'node:path'
import type { Followup, Project, Run, Session } from '#server/db/schema'
import { compactAgentSession, handoverPreamble, notesPreamble, runFollowupPrompt } from '#server/workflows/actions/ai'
import type { ActionRuntime } from '#server/workflows/actions'
import { bootPreview } from '#server/workflows/actions/ddev-start'
import { createContext } from '#server/workflows/context'
import { getIntegration } from '#server/integrations'
import { handBackObject, takeObject } from '#server/integrations/assignee'
import { sessionCheckoutDir } from '#server/utils/storage'
import { agentRepliedSince, reopenSession, taskBriefing, workObject, withSessionLinks } from '#server/utils/sessions'
import { brokenPreviewLinks, withoutLinks } from '#server/utils/preview-links'
import { continueOnceAnswered, dropRequests } from '#server/stores/agent-requests'
import { transcriptSink } from '#server/utils/agent-items'
import { notice } from '#server/daemon/agent'
import { currentBranch } from '#server/daemon/git'
import { leftOutOfEnv } from '#server/daemon/sandbox'
import { dropPreview, rebootEnv, releaseWorkspace, reviveEnv, reviveWithoutPreview } from '#server/daemon/envs'
import { sessionSandbox } from '#server/daemon/session-sandbox'
import { bootFresh, isInSetup, setupIntro, setupOutcome } from '#server/daemon/setup'
import type { PageFacts } from '#server/daemon/page-check'
import { COMPACT_COMMAND, PREVIEW_ACTIONS, type PreviewAction } from '#shared/utils/followup'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { matchCommand, referencedSkills, skillHint } from '#shared/utils/agent-config'
import { followupAttachmentsDir, SANDBOX_ATTACHMENTS_DIR, removeAttachments, sandboxAttachmentPath } from '#server/utils/attachments'
import { getProject, requireProject } from '#server/stores/projects'
import { getSessionRow, isBaseBranch, requireSession, touchSessionPreview, updateSession } from '#server/stores/sessions'
import { appendRunLog, getRun, latestWorkflowRun, readRunLog, runLogBytes, updateRun } from '#server/stores/runs'
import { createRunStep, lastSuccessfulSessionStep, updateRunStep } from '#server/stores/run-steps'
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
  continueOnceAnswered(followup.sessionId)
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
  const inSetup = isInSetup(project, session.id)
  // Without a preview, only the workspace has to take new env values.
  const restartsWorkspace = followup.previewAction === 'restart' && session.tier === 'code' && !inSetup
  // A turn with a preview action boots nowhere else: a failure reaches the agent, and no other
  // boot runs the config the agent is fixing.
  const action = restartsWorkspace ? null : followup.previewAction ?? (inSetup && session.envState !== 'up' ? 'start' : null)
  // Only the restore notices: a reboot's ddev output would flood the transcript.
  if (restartsWorkspace && session.envState !== 'archived') await rebootEnv(session.id, undefined, signal)
  else if (!action || session.envState === 'archived') await reviveEnv(session.id, session.envState === 'archived' ? log : undefined, { signal })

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
  // A preview the action left stopped would only fail the same way again, so the agent works on the cause in a workspace.
  let inWorkspace = false
  if (action) {
    rt.sandbox = {
      ...rt.sandbox,
      ensureUp: () => inWorkspace ? reviveWithoutPreview(session.id).then(() => {}) : reviveEnv(session.id, undefined, { bootLostPreview: false }),
    }
  }

  if (followup.prompt === COMPACT_COMMAND) return compactAgentSession(rt, sink, followup.model)
  const result = action ? await runPreviewAction(rt, sink, followup, action, inSetup) : null
  const booted = requireSession(session.id)
  inWorkspace = result?.ok === false && booted.envState === 'stopped'
  try {
    // A boot replaces the container the files are copied into.
    if (followup.attachments.length) await stageAttachments(rt, followup)
    const catalog = sessionAgentCatalog(session.id)
    const hint = skillHint(referencedSkills(followup.prompt, catalog.skills.map(s => s.name)))
    const boot = action && result ? bootReport(project, booted, { action, result, inWorkspace }) : ''
    // Someone wrote it, also when their message had to boot the preview first.
    const written = !followup.previewAction && followup.origin !== 'agent'
    const command = written ? matchCommand(catalog, followup.prompt) : null
    const reply = command
      ? await runFollowupPrompt(rt, followup.prompt, sink, followup.model, { command, syntheticContext: `${boot}${followupContext(followup, booted, hint)}` })
      : await runFollowupPrompt(rt, written ? `${boot}${followupMessage(followup, booted, hint)}` : continueMessage(followup, booted, boot), sink, followup.model)
    if (session.agentHandover || session.agentNotes) {
      updateSession(session.id, { agentHandover: null, agentNotes: null })
    }
    await syncSessionBranch(session.id, run.id, rt)
    return reply
  }
  finally {
    if (inWorkspace) await releaseWorkspace(session.id)
  }
}

async function postMentionReply(followup: Followup, text: string): Promise<void> {
  const session = getSessionRow(followup.sessionId)
  const project = session && getProject(session.projectId)
  const object = session && answersThread(followup) ? workObject(session.id, followup.objectId) : null
  if (!session || !project || !object) return
  if (agentRepliedSince(session.id, followup.startedAt ?? followup.createdAt)) return
  // The agent asked for a preview: the turn after the boot answers the thread.
  const next = queuedAgentFollowup({ runId: followup.runId })
  if (next && answersThread(next)) return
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

type PreviewResult = { leftOut: string[] } & ({ ok: true, page?: PageFacts | null } | { ok: false, failure: string })

const FAILURE_LOG_LINES = 60

// The session log shows it like any boot: as a step of the run the log streams.
async function runPreviewAction(rt: ActionRuntime, sink: ReturnType<typeof transcriptSink>, followup: Followup, action: PreviewAction, inSetup: boolean): Promise<PreviewResult> {
  const { verb, running, done } = PREVIEW_ACTIONS[action]
  const logRun = latestWorkflowRun(followup.sessionId) ?? getRun(followup.runId)!
  const logStart = runLogBytes(logRun.id)
  // A later lost-preview reboot reads its boot commands from the newest successful boot step.
  const commands = lastSuccessfulSessionStep(followup.sessionId, 'ddev-start')?.params?.commands as string | undefined
  const params = commands ? { commands } : {}
  const rowId = createRunStep({
    runId: logRun.id,
    stepIndex: logRun.steps?.length ?? 0,
    stepId: `agent-${action}-${followup.id}`,
    type: 'ddev-start',
    origin: 'followup',
    params,
    logStart,
    startedAt: new Date(),
  })
  const status = (text: string, state: 'in_progress' | 'completed' | 'failed', output: string | null = null) =>
    sink.item({ key: 'boot-preview', type: 'tool', kind: 'preview', text, status: state, output })
  const log = (text: string) => appendRunLog(logRun.id, text)
  const leftOut = () => leftOutOfEnv(readRunLog(logRun.id, logStart).text)
  const bootRt = { ...rt, log }
  // While the project is set up, the agent runs the boot commands itself and needs the containers for that.
  const boot = () => bootPreview(bootRt, inSetup ? { bare: true, keepRunning: true } : { stepCommands: commands })
  const session = getSessionRow(rt.sessionId)
  status(running, 'in_progress')
  let fresh: Awaited<ReturnType<typeof bootFresh>> | undefined
  let outputs: Record<string, unknown> | undefined
  try {
    // A stopped preview starts again with its database, like a restart.
    if (session?.tier === 'preview' && (action === 'restart' || (action === 'start' && session.envState === 'stopped'))) {
      await rebootEnv(rt.sessionId, log, rt.signal)
    }
    else if (action === 'rebuild') {
      await dropPreview(rt.sessionId, log, rt.signal)
      await boot()
    }
    else if (action === 'check' || action === 'save') {
      fresh = await bootFresh(bootRt, { saveDatabase: action === 'save' })
      outputs = { checked: fresh.checked }
    }
    else {
      await boot()
    }
    updateRunStep(rowId, { status: 'success', outputs, finishedAt: new Date() })
    status(done, 'completed')
    return { ok: true, page: fresh?.page, leftOut: leftOut() }
  }
  catch (e) {
    const message = (e as Error).message
    updateRunStep(rowId, { status: rt.signal.aborted ? 'cancelled' : 'failed', error: message, finishedAt: new Date() })
    status(`The preview did not ${verb}`, 'failed', message)
    if (rt.signal.aborted) throw e
    const tail = readRunLog(logRun.id, logStart).text.trim().split('\n').slice(-FAILURE_LOG_LINES).join('\n')
    return { ok: false, failure: tail ? `${message}\n\nThe end of its log:\n${tail}` : message, leftOut: leftOut() }
  }
}

function leftOutText(leftOut: string[]): string {
  return leftOut.length
    ? `The environment started without some of what \`.ddev\` asks for:\n${leftOut.map(line => `- ${line}`).join('\n')}\nIf something needs one of these, solve it another way.`
    : ''
}

function bootReport(project: Project, session: Session, { action, result, inWorkspace }: { action: PreviewAction, result: PreviewResult, inWorkspace: boolean }): string {
  const inSetup = isInSetup(project, session.id)
  const { verb, past } = PREVIEW_ACTIONS[action]
  const parts = inSetup && !session.agentSessionId ? [setupIntro(requireProject(project.id), session)] : []
  if (result.ok) parts.push(`Knecht ${past} the preview.`)
  else {
    parts.push(
      `The preview did not ${verb}: ${result.failure}`,
      inWorkspace ? 'The preview is stopped, so this turn runs in a workspace with the checkout and no database or running site.' : '',
      inSetup
        ? `Fix the cause and run ${inWorkspace ? 'knecht-preview start' : 'knecht-setup check'} again.`
        : 'If you can fix the cause, fix it and run knecht-preview again. Otherwise continue without the preview and say that it is missing.',
    )
  }
  parts.push(leftOutText(result.leftOut))
  if (inSetup && session.agentSessionId) parts.push(setupOutcome(requireProject(project.id), action, result))
  return `${parts.filter(Boolean).join('\n\n')}\n\n`
}

function continueMessage(followup: Followup, session: Session, boot: string): string {
  const project = requireProject(session.projectId)
  const inSetup = isInSetup(project, session.id)
  const parts = [
    taskBriefing(session.id, followup.objectId, followup.requestedBy, !followup.replyTo).trim(),
    // A turn without a boot can be the first one as well: the agent never got to the one before.
    inSetup && !session.agentSessionId && !boot ? setupIntro(project, session) : '',
    boot.trim(),
    followup.prompt,
    inSetup ? '' : 'Continue the task you were working on.',
  ]
  return `${carriedOver(session)}${parts.filter(Boolean).join('\n\n')}`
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

// Told once: the turn that gets it clears both.
function carriedOver(session: Session): string {
  return `${session.agentHandover ? handoverPreamble(session.agentHandover) : ''}${session.agentNotes ? notesPreamble(session.agentNotes) : ''}`
}

function followupPreamble(followup: Followup, session: Session): string {
  const thread = taskBriefing(session.id, followup.objectId, followup.requestedBy, followup.origin === 'dashboard')
  const codeOnly = session.tier === 'code' ? 'This is a code session (no database, no running site).\n\n' : ''
  return `${carriedOver(session)}${thread}${codeOnly}`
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
  const sessionId = 'sessionId' in scope ? scope.sessionId : getRun(scope.runId)?.sessionId
  if (sessionId !== undefined) dropRequests(sessionId, r => followupIds.includes(r.followupId))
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
