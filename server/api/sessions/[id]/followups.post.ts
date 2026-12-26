import { z } from 'zod'
import { activeSteerTarget, steerActiveSession } from '#server/daemon/opencode-server'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { dispatchRuns, startFollowupNow } from '#server/daemon/dispatcher'
import { titleRun } from '#server/daemon/run-title'
import { requireSessionAction } from '#server/utils/session-actions'
import { emitItem } from '#server/utils/transcript'
import { canSteerPrompt, checkAttachments, CLEAR_COMMAND, MAX_ATTACHMENTS, MAX_ATTACHMENTS_BYTES, PR_COMMAND, PUBLISH_FOLLOWUP_PROMPT } from '#shared/utils/followup'
import { MODEL_NAME_RE } from '#shared/utils/ai'
import { createWithAttachments } from '#server/utils/attachments'
import { requireSession, sessionHasActiveWork, updateSession } from '#server/stores/sessions'
import { latestSessionRun, sessionHasRunTitle } from '#server/stores/runs'
import { createFollowup } from '#server/stores/followups'
import { createAgentItem } from '#server/stores/agent-items'
import { defineEventHandler, createError, readBody, getHeader } from 'h3'
import { readBoundedFormData, requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireMember } from '#server/utils/member-session'

const MAX_FOLLOWUP_BYTES = MAX_ATTACHMENTS_BYTES + 1024 * 1024

const bodySchema = z.object({
  prompt: z.string().trim().min(1),
  model: z.string().trim().regex(MODEL_NAME_RE).optional(),
  mode: z.enum(['queue', 'steer']).optional(),
})

export default defineEventHandler(async (event) => {
  const session = requireSession(requireIntParam(event))

  const { fields, files } = await readFollowupBody(event)
  const result = bodySchema.safeParse(fields)
  if (!result.success) {
    zodBadRequest(result.error, 'Invalid follow-up')
  }
  const attachmentIssue = checkAttachments(files)
  if (attachmentIssue) {
    throw createError({ statusCode: attachmentIssue.statusCode, statusMessage: attachmentIssue.message })
  }

  const user = await requireMember(event)
  requireSessionAction(session.id, 'followup')
  const busy = sessionHasActiveWork(session.id)
  // A message belongs to the piece of work the session was given last.
  const run = latestSessionRun(session.id)!

  if (result.data.prompt === CLEAR_COMMAND) {
    if (busy) throw createError({ statusCode: 409, statusMessage: 'Wait for the running turn to finish before clearing.' })
    // No agent involved: the next turn simply starts a new agent session.
    const now = new Date()
    const followup = createFollowup({
      sessionId: session.id,
      runId: run.id,
      prompt: CLEAR_COMMAND,
      requestedBy: user.login,
      status: 'success',
      startedAt: now,
      finishedAt: now,
    })
    updateSession(session.id, { agentSessionId: null, agentHandover: null })
    const item = createAgentItem({
      sessionId: session.id,
      followupId: followup.id,
      seq: 0,
      type: 'divider',
      text: 'New conversation. The agent no longer knows the messages above.',
    })
    emitItem(item)
    return followup
  }

  const steerTarget = result.data.mode === 'steer' && busy ? activeSteerTarget(session.id) : null
  const catalog = steerTarget ? sessionAgentCatalog(session.id) : null
  if (
    steerTarget
    && catalog
    && canSteerPrompt({
      prompt: result.data.prompt,
      hasAttachments: files.length > 0,
      customCommandNames: catalog.commands.map(c => c.name),
      skillNames: catalog.skills.map(s => s.name),
      requestedModel: result.data.model ?? null,
      runningModel: steerTarget.model,
      defaultModel: steerTarget.defaultModel,
    })
  ) {
    const prompt = result.data.prompt === PR_COMMAND ? PUBLISH_FOLLOWUP_PROMPT : result.data.prompt
    if (await steerActiveSession(session.id, prompt, user.login)) {
      return { steered: true }
    }
  }

  let startNow = false
  const followup = await createWithAttachments(files, (attachments) => {
    // The run may have been cancelled, or another message started, while this one was steered or its files written.
    requireSessionAction(session.id, 'followup')
    startNow = requireSession(session.id).envState === 'up' && !sessionHasActiveWork(session.id)
    return createFollowup({
      sessionId: session.id,
      runId: run.id,
      prompt: result.data.prompt === PR_COMMAND ? PUBLISH_FOLLOWUP_PROMPT : result.data.prompt,
      model: result.data.model ?? null,
      requestedBy: user.login,
      objectId: run.objectId,
      attachments,
    })
  })
  // A session started without a workflow only says "New Code Session" or "New Preview Session" until its first prompt names it.
  if (run.workflowId === null && run.kind === 'workflow' && result.data.prompt !== PR_COMMAND && !sessionHasRunTitle(session.id))
    void titleRun(run.id, result.data.prompt)

  if (startNow) startFollowupNow(followup)
  else dispatchRuns()

  return followup
})

// JSON from the dashboard's plain sends, multipart once files ride along.
async function readFollowupBody(event: Parameters<typeof readBody>[0]): Promise<{ fields: Record<string, unknown>, files: File[] }> {
  if (!(getHeader(event, 'content-type') ?? '').startsWith('multipart/form-data')) {
    return { fields: (await readBody(event)) ?? {}, files: [] }
  }
  const form = await readBoundedFormData(
    event,
    MAX_FOLLOWUP_BYTES,
    `At most ${MAX_ATTACHMENTS} files and ${MAX_ATTACHMENTS_BYTES / 1024 / 1024} MB in total per message`,
  )
  const fields: Record<string, unknown> = {}
  const files: File[] = []
  for (const [name, value] of form) {
    if (typeof value === 'string') fields[name] = value
    else files.push(value)
  }
  return { fields, files }
}
