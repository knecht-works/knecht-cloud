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
import { emitFollowup, finishFollowup } from '#server/utils/transcript'
import { notice } from '#server/daemon/agent'
import { currentBranch } from '#server/daemon/git'
import { dropPreview, rebootEnv, releaseWorkspace, reviveEnv, reviveWithoutPreview } from '#server/daemon/envs'
import { sessionSandbox } from '#server/daemon/session-sandbox'
import { COMPACT_COMMAND, PREVIEW_ACTIONS, type PreviewAction } from '#shared/utils/followup'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { matchCommand, referencedSkills, skillHint } from '#shared/utils/agent-config'
import { followupAttachmentsDir, SANDBOX_ATTACHMENTS_DIR, sandboxAttachmentPath } from '#server/utils/attachments'
import { getProject } from '#server/stores/projects'
import { getSessionRow, isBaseBranch, requireSession, touchSessionPreview, updateSession } from '#server/stores/sessions'
import { appendRunLog, getRun, latestWorkflowRun, readRunLog, runLogBytes, updateRun, startQueuedRun, finishActiveRun, cancelActiveMentionRuns } from '#server/stores/runs'
import { createRunStep, lastSuccessfulSessionStep, updateRunStep } from '#server/stores/run-steps'
import { getFollowup, claimQueuedFollowup, cancelActiveFollowups, queuedAgentFollowup } from '#server/stores/followups'

const controllers = new Map<number, AbortController>()

export function cancelFollowup(sessionId: number): boolean {
  const controller = controllers.get(sessionId)
  if (!controller) return false
  controller.abort()
  return true
}

export async function startFollowup(followupId: number): Promise<void> {
  try {
    if (!claimQueuedFollowup(followupId)) return
    emitFollowup(followupId)

    const followup = getFollowup(followupId)
    const session = followup && getSessionRow(followup.sessionId)
    const run = followup && getRun(followup.runId)
    const project = session && getProject(session.projectId)
    if (!followup || !session || !run || !project) {
      if (followup) finishFollowup(followupId, 'failed', 'Session or project no longer exists')
      return
    }

    reopenSession(session)

    // The runner never touches a mention's run row, so its lifecycle is mirrored here.
    const mirrorsRun = followup.origin !== 'dashboard' && run.kind === 'mention'
    if (mirrorsRun) {
      startQueuedRun(run.id)
    }

    const controller = new AbortController()
    controllers.set(session.id, controller)
    touchSessionPreview(session.id)
    const log = (text: string) => transcriptSink(session.id, followupId).item(notice(text.trim()))
    const fromThread = answersThread(followup)
    if (fromThread) await takeObject(session, run.id, project, log)
    try {
      const reply = await execFollowup(followup, session, run, project, controller)
      finishFollowup(followupId, 'success')
      if (mirrorsRun && !queuedAgentFollowup(session.id)) finishActiveRun(run.id, 'success')
      await postMentionReply(followup, session, project, reply)
    }
    catch (e) {
      const cancelled = controller.signal.aborted
      finishFollowup(followupId, 'failed', cancelled ? 'Cancelled' : (e as Error).message)
      if (mirrorsRun && !queuedAgentFollowup(session.id)) finishActiveRun(run.id, cancelled ? 'cancelled' : 'failed')
      if (!cancelled) {
        await postMentionReply(followup, session, project, `I could not finish this: ${(e as Error).message}`)
      }
    }
    finally {
      controllers.delete(session.id)
      touchSessionPreview(session.id)
    }
    // A dashboard turn never takes the ticket, but a run that ended during it left the hand-back to this turn.
    await handBackObject(session, run.id, project, fromThread ? log : () => {})
  }
  catch (e) {
    finishFollowup(followupId, 'failed', (e as Error).message)
  }
}

async function execFollowup(followup: Followup, session: Session, run: Run, project: Project, controller: AbortController): Promise<string> {
  // A follow-up has no log segment: everything it produces is a transcript item.
  const sink = transcriptSink(session.id, followup.id)
  const log = (text: string) => {
    if (text.trim()) sink.item(notice(text.trim()))
  }
  // An agent turn runs the preview action its previous turn asked for and boots nowhere else: a
  // failure reaches the agent, and no other boot runs the config the agent is fixing.
  const action = followup.origin === 'agent' ? followup.previewAction ?? 'start' : null
  // Only the restore notices: a reboot's ddev output would flood the transcript.
  if (!action || session.envState === 'archived') await reviveEnv(session.id, session.envState === 'archived' ? log : undefined)

  const rt: ActionRuntime = {
    runId: run.id,
    sessionId: session.id,
    project,
    checkoutDir: sessionCheckoutDir(session.id),
    ctx: createContext(run.id, project, run.inputs ?? {}),
    log,
    signal: controller.signal,
    sandbox: sessionSandbox(session.id, () => {}, controller.signal),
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
  if (followup.attachments.length) await stageAttachments(rt, followup)
  const result = action ? await runPreviewAction(rt, sink, followup, action) : null
  inWorkspace = result?.ok === false && getSessionRow(session.id)?.envState === 'stopped'
  try {
    const catalog = sessionAgentCatalog(session.id)
    const hint = skillHint(referencedSkills(followup.prompt, catalog.skills.map(s => s.name)))
    const command = action ? null : matchCommand(catalog, followup.prompt)
    const reply = command
      ? await runFollowupPrompt(rt, followup.prompt, sink, followup.model, { command, syntheticContext: followupContext(followup, session, hint) })
      : await runFollowupPrompt(rt, action && result ? continueMessage(followup, session, action, result, inWorkspace) : followupMessage(followup, session, hint), sink, followup.model)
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

// An agent follow-up has a thread to answer only when it continues a mention.
function answersThread(followup: Followup): boolean {
  return followup.origin === 'mention' || (followup.origin === 'agent' && !!followup.replyTo)
}

async function postMentionReply(followup: Followup, session: Session, project: Project, text: string): Promise<void> {
  const object = answersThread(followup) ? workObject(session.id, followup.objectId) : null
  if (!object) return
  if (agentRepliedSince(session.id, followup.startedAt ?? followup.createdAt)) return
  // The agent asked for a preview: the turn after the boot answers the thread.
  if (queuedAgentFollowup(session.id)) return
  try {
    // The turn may have booted the preview, which the row read before it does not show.
    const broken = await brokenPreviewLinks(getSessionRow(session.id) ?? session, text)
    if (broken.length) {
      transcriptSink(session.id, followup.id).item(notice(`Removed links from the reply that do not lead to a working page: ${broken.map(b => `${b.url} (${b.reason})`).join(', ')}`))
    }
    await getIntegration(object.integration).capabilities.comment(project, object, withSessionLinks(withoutLinks(text, broken), session.id, object), followup.replyTo)
  }
  catch (e) {
    transcriptSink(session.id, followup.id).item(notice(`Could not post the reply on the thread: ${(e as Error).message}`))
  }
}

type PreviewResult = { ok: true } | { ok: false, failure: string }

const FAILURE_LOG_LINES = 60

// The session log shows it like any boot: as a step of the run the log streams.
async function runPreviewAction(rt: ActionRuntime, sink: ReturnType<typeof transcriptSink>, followup: Followup, action: PreviewAction): Promise<PreviewResult> {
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
  const boot = () => ddevStartAction.run({ type: 'ddev-start', ...params }, { ...rt, log })
  const session = getSessionRow(rt.sessionId)
  status(running, 'in_progress')
  try {
    // A stopped preview starts again with its database, like a restart.
    if (action === 'restart' || (action === 'start' && session?.tier === 'preview' && session.envState === 'stopped')) {
      await rebootEnv(rt.sessionId, log, rt.signal)
    }
    else if (action === 'rebuild') {
      await dropPreview(rt.sessionId, log, rt.signal)
      await boot()
    }
    else {
      await boot()
    }
    updateRunStep(rowId, { status: 'success', finishedAt: new Date() })
    status(done, 'completed')
    return { ok: true }
  }
  catch (e) {
    const message = (e as Error).message
    updateRunStep(rowId, { status: rt.signal.aborted ? 'cancelled' : 'failed', error: message, finishedAt: new Date() })
    status(`The preview did not ${verb}`, 'failed', message)
    if (rt.signal.aborted) throw e
    const tail = readRunLog(logRun.id, logStart).text.trim().split('\n').slice(-FAILURE_LOG_LINES).join('\n')
    return { ok: false, failure: tail ? `${message}\n\nThe end of its log:\n${tail}` : message }
  }
}

function continueMessage(followup: Followup, session: Session, action: PreviewAction, result: PreviewResult, inWorkspace: boolean): string {
  const thread = taskBriefing(session.id, followup.objectId, followup.requestedBy, !followup.replyTo)
  const { verb, past } = PREVIEW_ACTIONS[action]
  const outcome = result.ok
    ? `Knecht ${past} the preview you asked for with knecht-preview. Continue the task you were working on.`
    : `The preview you asked for with \`knecht-preview ${action}\` did not ${verb}: ${result.failure}\n\n${inWorkspace ? 'The preview is stopped, so this turn runs in a workspace with the checkout and no database or running site. ' : ''}If you can fix the cause, fix it and run knecht-preview again. Otherwise continue without the preview and say that it is missing.`
  const next = followup.prompt ? `\n\nWhat you wanted to do with it: ${followup.prompt}` : ''
  return `${thread}${outcome}${next}`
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

// Mention anchor runs go with their follow-ups: nothing else moves those rows out of queued/running.
export function cancelFollowupWork(sessionId: number, runId?: number): number {
  const flipped = cancelActiveFollowups(runId === undefined ? { sessionId } : { runId })
  for (const id of flipped) emitFollowup(id)
  cancelActiveMentionRuns(runId === undefined ? { sessionId } : { runId })
  cancelFollowup(sessionId)
  return flipped.length
}
