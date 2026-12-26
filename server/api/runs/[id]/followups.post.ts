import { z } from 'zod'
import { activeSteerTarget, steerActiveSession } from '#server/daemon/opencode-server'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { dispatchRuns, startFollowupNow } from '#server/daemon/dispatcher'
import { titleRun } from '#server/daemon/run-title'
import { sessionHasActiveWork } from '#server/utils/sessions'
import { emitFollowup, emitItem } from '#server/utils/transcript'
import { canSteerPrompt, checkAttachments, CLEAR_COMMAND, MAX_ATTACHMENTS, MAX_ATTACHMENTS_BYTES, PR_COMMAND, PUBLISH_FOLLOWUP_PROMPT } from '#shared/utils/followup'
import { MODEL_NAME_RE } from '#shared/utils/ai'
import { cancelledRunBlocksFollowups } from '#shared/utils/run'
import { createWithAttachments } from '#server/utils/attachments'
import { requireSession, updateSession } from '#server/stores/sessions'
import { requireRun, sessionHasRunTitle } from '#server/stores/runs'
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
  const id = requireIntParam(event)
  const run = requireRun(id)
  const session = requireSession(run.sessionId)

  const { fields, files } = await readFollowupBody(event)
  const result = bodySchema.safeParse(fields)
  if (!result.success) {
    zodBadRequest(result.error, 'Invalid follow-up')
  }
  const attachmentIssue = checkAttachments(files)
  if (attachmentIssue) {
    throw createError({ statusCode: attachmentIssue.statusCode, statusMessage: attachmentIssue.message })
  }

  if (cancelledRunBlocksFollowups(run)) {
    throw createError({ statusCode: 409, statusMessage: 'A cancelled run accepts no follow-ups. Retry it first.' })
  }
  // A queued or running run boots the environment itself; the follow-up waits behind it.
  const pending = run.status === 'queued' || run.status === 'running'
  if (!pending && session.envState === 'down') {
    throw createError({ statusCode: 409, statusMessage: 'The session\'s environment is gone. Run the workflow again.' })
  }
  const busy = pending || sessionHasActiveWork(session.id)
  const user = await requireMember(event)

  if (result.data.prompt === CLEAR_COMMAND) {
    if (busy) throw createError({ statusCode: 409, statusMessage: 'Wait for the running turn to finish before clearing.' })
    // No agent involved: the next turn simply starts a new agent session.
    const now = new Date()
    const followup = createFollowup({
      sessionId: session.id,
      runId: id,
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
    emitFollowup(followup.id)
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
    // Another message may have started while the files were written.
    startNow = requireSession(session.id).envState === 'up' && !sessionHasActiveWork(session.id)
    return createFollowup({
      sessionId: session.id,
      runId: id,
      prompt: result.data.prompt === PR_COMMAND ? PUBLISH_FOLLOWUP_PROMPT : result.data.prompt,
      model: result.data.model ?? null,
      requestedBy: user.login,
      objectId: run.objectId,
      attachments,
    })
  })
  emitFollowup(followup.id)
  // A session started without a workflow only says "New Code Session" or "New Preview Session" until its first prompt names it.
  if (run.workflowId === null && run.kind === 'workflow' && result.data.prompt !== PR_COMMAND && !sessionHasRunTitle(session.id))
    void titleRun(run.id, result.data.prompt)

  if (startNow) startFollowupNow(followup.id)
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
