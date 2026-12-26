import type { Project, Session } from '#server/db/schema'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { titleRun } from '#server/daemon/run-title'
import type { Integration, ReplyTarget, WebhookComment } from '#server/integrations'
import { withKnownStack } from '#server/utils/framework'
import { emptyInputs } from '#server/utils/inputs'
import { resolveObjectSession } from '#server/utils/sessions'
import { emitFollowup } from '#server/utils/transcript'
import { sessionHasActiveWork } from '#server/stores/sessions'
import { appendRunLog, createRun } from '#server/stores/runs'
import { getWorkflowRow } from '#server/stores/workflows'
import { ensureStepIds, type Step } from '#shared/utils/workflow'
import { projectEnv } from '#shared/utils/env-spec'
import { createFollowup } from '#server/stores/followups'

export async function handleMention(integration: Integration, project: Project, comment: WebhookComment): Promise<string> {
  if (comment.fromSelf) return 'ignored (comment by Knecht itself)'
  if (!comment.body) return 'ignored (empty comment)'
  if (!comment.mentionsKnecht) return 'ignored (no mention)'
  if (!project.mentionsEnabled) return 'ignored (mentions disabled for project)'
  if (!integration.mentions.allowsAuthor(comment.author)) return `ignored (${comment.author.name} is not an instance member)`

  const { object } = comment
  void integration.mentions.acknowledge?.(project, comment).catch(() => {})

  const wantsPreview = project.mentionPreview && await hasBootCommands(project)
  const { session, objectId } = resolveObjectSession(project, object, null)
  const replyTo: ReplyTarget = { thread: comment.thread ?? null, person: comment.author }

  if (session.envState === 'down' && !sessionHasActiveWork(session.id)) {
    const starterRow = project.starterWorkflowId ? getWorkflowRow(project.starterWorkflowId) : undefined
    const starter = starterRow?.publishedAt ? starterRow : undefined
    const bootStep: Step[] = wantsPreview ? [{ type: 'ddev-start', id: 'mention-preview' }] : []
    const run = createRun({
      projectId: project.id,
      sessionId: session.id,
      workflow: starter?.name ?? (wantsPreview ? 'Boot preview' : 'Checkout'),
      workflowId: starter?.id ?? null,
      trigger: 'mention',
      branch: session.branch ?? project.defaultBranch,
      inputs: emptyInputs('mention'),
      steps: [...bootStep, ...ensureStepIds(starter?.steps ?? [])],
    })
    if (starterRow && !starter) {
      appendRunLog(run.id, `Skipped the setup workflow '${starterRow.name}': it is not published.\n`)
    }
    queueMentionRun(project, session, objectId, comment.body, replyTo)
    dispatchRuns()
    return `queued setup run ${run.id} + mention run on session ${session.id}`
  }

  const runId = queueMentionRun(project, session, objectId, comment.body, replyTo)
  dispatchRuns()
  return `queued mention run ${runId} on session ${session.id}`
}

async function hasBootCommands(project: Project): Promise<boolean> {
  // GitHub being down must not lose the mention.
  const known = await withKnownStack(project).catch(() => project)
  return !!projectEnv(known).bootCommands.value.trim()
}

function queueMentionRun(project: Project, session: Session, objectId: number | null, prompt: string, replyTo: ReplyTarget): number {
  const runId = createRun({
    projectId: project.id,
    sessionId: session.id,
    workflow: 'Mention',
    kind: 'mention',
    trigger: 'mention',
    objectId,
    branch: session.branch ?? project.defaultBranch,
    actor: replyTo.person,
  }).id
  const followup = createFollowup({
    sessionId: session.id,
    runId,
    prompt,
    requestedBy: replyTo.person.name,
    objectId,
    replyTo,
    origin: 'mention',
  })
  emitFollowup(followup.id)
  void titleRun(runId, prompt)
  return runId
}
