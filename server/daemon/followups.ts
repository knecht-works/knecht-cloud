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
import { dropEnvRequests } from '#server/stores/env-requests'
import { transcriptSink } from '#server/utils/agent-items'
import { notice } from '#server/daemon/agent'
import { currentBranch } from '#server/daemon/git'
import { bootProblem, hasUnpublishedFixes, isSetupSession, publishFixesMessage, rememberAgentSettings, resetCheckout, setupMessage } from '#server/daemon/setup-boot'
import { startPageProblem } from '#server/daemon/page-check'
import { sessionPreviewUrl } from '#server/utils/preview-target'
import { aiConnection } from '#server/utils/ai-connection'
import { dropPreview, rebootEnv, releaseWorkspace, reviveEnv, reviveWithoutPreview } from '#server/daemon/envs'
import { sessionSandbox } from '#server/daemon/session-sandbox'
import { COMPACT_COMMAND, PREVIEW_ACTIONS, type PreviewAction } from '#shared/utils/followup'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { matchCommand, referencedSkills, skillHint } from '#shared/utils/agent-config'
import { followupAttachmentsDir, SANDBOX_ATTACHMENTS_DIR, removeAttachments, sandboxAttachmentPath } from '#server/utils/attachments'
import { getProject, requireProject } from '#server/stores/projects'
import { getSessionRow, isBaseBranch, requireSession, touchSessionPreview, updateSession } from '#server/stores/sessions'
import { appendRunLog, getRun, latestWorkflowRun, readRunLog, runLogBytes, updateRun } from '#server/stores/runs'
import { createRunStep, lastSuccessfulSessionStep, updateRunStep } from '#server/stores/run-steps'
import { answersThread, cancelActiveFollowups, claimQueuedFollowup, clearPreviewAction, deleteQueuedFollowup, failInterruptedFollowups, finishRunningFollowup, queuedAgentFollowup } from '#server/stores/followups'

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
  // An agent turn runs the preview action its previous turn asked for and boots nowhere else: a
  // failure reaches the agent, and no other boot runs the config the agent is fixing.
  let answered = followup.origin === 'agent' && !followup.previewAction && isSetupSession(project, session.id)
  let action = followup.origin === 'agent' && !answered ? followup.previewAction ?? 'start' : null
  // Only the restore notices: a reboot's ddev output would flood the transcript.
  if ((!action && !answered) || session.envState === 'archived') await reviveEnv(session.id, session.envState === 'archived' ? log : undefined, { signal })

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
  if (action || answered) {
    rt.sandbox = {
      ...rt.sandbox,
      ensureUp: () => inWorkspace ? reviveWithoutPreview(session.id).then(() => {}) : reviveEnv(session.id, undefined, { bootLostPreview: false }),
    }
  }

  if (followup.prompt === COMPACT_COMMAND) return compactAgentSession(rt, sink, followup.model)
  if (followup.attachments.length) await stageAttachments(rt, followup)
  const setup = answered || (!!action && isSetupSession(project, session.id))
  if (setup && session.envState === 'down') throw new Error('The session has no checkout')
  const refused = setup && action ? await bootProblem(project, session.id, { onTask: !!followup.prompt }) : null
  if (refused) {
    if (!aiConnection(project.id).aiKeyEnc) throw new Error(refused)
    clearPreviewAction(followup.id)
    action = null
    answered = true
  }
  const fixed = setup && await hasUnpublishedFixes(session.id)
  const result = action ? await runPreviewAction(rt, sink, followup, action, setup) : null
  if (setup) await rememberAgentSettings(session, { tested: !!result?.ok })
  // In a setup only a turn the user asked for has a prompt: its task goes on after the boot.
  if (setup && ((result?.ok && !fixed && !followup.prompt) || !aiConnection(project.id).aiKeyEnc)) return ''
  inWorkspace = (answered || result?.ok === false) && getSessionRow(session.id)?.envState === 'stopped'
  const message = (hint: string): string | Promise<string> => {
    if (answered) return setupMessage(requireProject(project.id), session, { answered: true, refused, task: followup.prompt }, inWorkspace)
    if (!action || !result) return followupMessage(followup, session, hint)
    if (!setup) return continueMessage(followup, session, action, result, inWorkspace)
    if (result.ok && followup.prompt) return `${continueMessage(followup, session, action, result, inWorkspace)}${fixed ? UNPUBLISHED_FIXES : ''}`
    return result.ok ? publishFixesMessage() : setupMessage(requireProject(project.id), session, { failure: result.failure }, inWorkspace)
  }
  try {
    const catalog = sessionAgentCatalog(session.id)
    const hint = skillHint(referencedSkills(followup.prompt, catalog.skills.map(s => s.name)))
    const command = action ? null : matchCommand(catalog, followup.prompt)
    const reply = command
      ? await runFollowupPrompt(rt, followup.prompt, sink, followup.model, { command, syntheticContext: followupContext(followup, session, hint) })
      : await runFollowupPrompt(rt, await message(hint), sink, followup.model)
    if (session.agentHandover || session.agentNotes) {
      updateSession(session.id, { agentHandover: null, agentNotes: null })
    }
    await syncSessionBranch(session.id, run.id, rt)
    return reply
  }
  finally {
    if (isSetupSession(project, session.id)) await rememberAgentSettings(session)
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

type PreviewResult = { ok: true, pageProblem: string | null } | { ok: false, failure: string }

const FAILURE_LOG_LINES = 60

// The session log shows it like any boot: as a step of the run the log streams.
async function runPreviewAction(rt: ActionRuntime, sink: ReturnType<typeof transcriptSink>, followup: Followup, action: PreviewAction, setup: boolean): Promise<PreviewResult> {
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
    // A setup saves what it tested, so it only ever tests what a new session goes through.
    if (setup) {
      await dropPreview(rt.sessionId, log, rt.signal)
      await resetCheckout(rt.sessionId, log)
      await boot()
      const problem = await startPageProblem(rt, log, { judged: true })
      if (problem) throw new Error(problem)
    }
    // A stopped preview starts again with its database, like a restart. A running one may be from before the new values.
    else if (action === 'restart' || (action === 'env' && session?.tier === 'preview') || (action === 'start' && session?.tier === 'preview' && session.envState === 'stopped')) {
      await rebootEnv(rt.sessionId, log, rt.signal)
    }
    else if (action === 'rebuild') {
      await dropPreview(rt.sessionId, log, rt.signal)
      await boot()
    }
    else {
      await boot()
    }
    // The site can be broken by what the agent works on, so this is news for it and no failed boot.
    const pageProblem = !setup && sessionPreviewUrl(requireSession(rt.sessionId)) ? await startPageProblem(rt, log, { judged: false }) : null
    updateRunStep(rowId, { status: 'success', finishedAt: new Date() })
    status(done, 'completed', pageProblem)
    return { ok: true, pageProblem }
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

const UNPUBLISHED_FIXES = '\n\nThis session sets up the project, and its checkout has commits that are not pushed. If the project does not boot without them, publish them with `knecht-git open-pr`.'

function continueMessage(followup: Followup, session: Session, action: PreviewAction, result: PreviewResult, inWorkspace: boolean): string {
  const thread = taskBriefing(session.id, followup.objectId, followup.requestedBy, !followup.replyTo)
  const { verb, past } = PREVIEW_ACTIONS[action]
  const [done, failed] = action === 'env'
    ? [`The user filled in the values you asked for with knecht-ask: they are env variables of the project now, and Knecht ${past} the preview with them.`, `The user filled in the values you asked for with knecht-ask, but the preview did not ${verb} with them`]
    : [`Knecht ${past} the preview you asked for with knecht-preview.`, `The preview you asked for with \`knecht-preview ${action}\` did not ${verb}`]
  const outcome = result.ok
    ? `${done} ${result.pageProblem ? `But the site does not work: ${result.pageProblem} Unless that is what you are working on, find the cause first. ` : ''}Continue the task you were working on.`
    : `${failed}: ${result.failure}\n\n${inWorkspace ? 'The preview is stopped, so this turn runs in a workspace with the checkout and no database or running site. ' : ''}If you can fix the cause, fix it and run knecht-preview again. Otherwise continue without the preview and say that it is missing.`
  const next = followup.prompt ? `\n\nWhat you wanted to do with it: ${followup.prompt}` : ''
  return `${carriedOver(session)}${thread}${outcome}${next}`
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
  if (sessionId !== undefined) dropEnvRequests(sessionId, r => r.followupId !== null && followupIds.includes(r.followupId))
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
