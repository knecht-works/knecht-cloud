import { z } from 'zod'
import { startFollowup } from '#server/daemon/followups'
import { activeSteerTarget, steerActiveSession } from '#server/daemon/opencode-server'
import { sessionAgentCatalog } from '#server/utils/agent-catalog'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { titleRun } from '#server/daemon/run-title'
import { sessionHasActiveWork } from '#server/utils/sessions'
import { emitFollowup, emitItem } from '#server/utils/transcript'
import { canSteerPrompt, CLEAR_COMMAND, PR_COMMAND, PUBLISH_FOLLOWUP_PROMPT } from '#shared/utils/followup'
import { MODEL_NAME_RE } from '#shared/utils/ai'
import { cancelledRunBlocksFollowups } from '#shared/utils/run'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, saveAttachments, type UploadedFile } from '#server/utils/attachments'
import { requireSession, updateSession } from '#server/stores/sessions'
import { requireRun, sessionHasRunTitle } from '#server/stores/runs'
import { createFollowup, updateFollowup } from '#server/stores/followups'
import { createAgentItem } from '#server/stores/agent-items'
import { defineEventHandler, createError, readBody, getHeader, readFormData } from 'h3'
import { requireIntParam, zodBadRequest } from '#server/utils/http'
import { requireUserSession } from '#imports'

const MAX_FOLLOWUP_BYTES = MAX_ATTACHMENTS * MAX_ATTACHMENT_BYTES + 1024 * 1024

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
  if (files.length > MAX_ATTACHMENTS) {
    throw createError({ statusCode: 400, statusMessage: `At most ${MAX_ATTACHMENTS} files per message` })
  }
  if (files.some(f => f.data.length > MAX_ATTACHMENT_BYTES)) {
    throw createError({ statusCode: 400, statusMessage: `Each file must be ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB or smaller` })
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
  const { user } = await requireUserSession(event)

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

  const inserted = createFollowup({
    sessionId: session.id,
    runId: id,
    prompt: result.data.prompt === PR_COMMAND ? PUBLISH_FOLLOWUP_PROMPT : result.data.prompt,
    model: result.data.model ?? null,
    requestedBy: user.login,
    objectId: run.objectId,
  })
  const attachments = saveAttachments(inserted.id, files)
  const followup = attachments.length
    ? updateFollowup(inserted.id, { attachments })!
    : inserted
  emitFollowup(followup.id)
  // A session started without a workflow only says "New Code Session" or "New Preview Session" until its first prompt names it.
  if (run.workflowId === null && run.kind === 'workflow' && result.data.prompt !== PR_COMMAND && !sessionHasRunTitle(session.id))
    void titleRun(run.id, result.data.prompt)

  if (session.envState === 'up' && !busy) void startFollowup(followup.id)
  else dispatchRuns()

  return followup
})

// JSON from the dashboard's plain sends, multipart once files ride along.
async function readFollowupBody(event: Parameters<typeof readBody>[0]): Promise<{ fields: Record<string, unknown>, files: UploadedFile[] }> {
  if (!(getHeader(event, 'content-type') ?? '').startsWith('multipart/form-data')) {
    return { fields: (await readBody(event)) ?? {}, files: [] }
  }
  // Refused before reading: the form parser holds the whole request in memory.
  if (!(Number(getHeader(event, 'content-length')) <= MAX_FOLLOWUP_BYTES)) {
    throw createError({ statusCode: 413, statusMessage: `At most ${MAX_ATTACHMENTS} files of ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB each per message` })
  }
  const fields: Record<string, unknown> = {}
  const files: UploadedFile[] = []
  for (const [name, value] of await readFormData(event)) {
    if (typeof value === 'string') fields[name] = value
    else files.push({ filename: value.name, type: value.type, data: Buffer.from(await value.arrayBuffer()) })
  }
  return { fields, files }
}
