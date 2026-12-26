import { publishStepsSchema } from '#server/workflows/schema'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { stopRunProcesses } from '#server/daemon/session-sandbox'
import { isRunExecuting } from '#server/daemon/runner'
import { requireRunAction } from '#server/utils/session-actions'
import { requireProject } from '#server/stores/projects'
import { requireSession } from '#server/stores/sessions'
import { requireWorkflowRow } from '#server/stores/workflows'
import { createRun } from '#server/stores/runs'
import { defineEventHandler, createError } from 'h3'
import { requireIntParam, zodBadRequest } from '#server/utils/http'

export default defineEventHandler(async (event) => {
  // Checked first: a follow-up of this run carries the same tag, and its commands must survive a refusal.
  const run = requireRunAction(requireIntParam(event), 'runAgain')
  const workflow = requireWorkflowRow(run.workflowId!)
  const validated = publishStepsSchema.safeParse(workflow.draftSteps ?? workflow.steps)
  if (!validated.success) {
    zodBadRequest(validated.error, 'The workflow is not complete')
  }

  const project = requireProject(run.projectId)
  const session = requireSession(run.sessionId)
  if (!await stopRunProcesses(session.id, run.id)) {
    throw createError({ statusCode: 409, statusMessage: 'A command of the previous attempt is still stopping. Try again in a moment.' })
  }
  if (isRunExecuting(run.id)) {
    throw createError({ statusCode: 409, statusMessage: 'The previous attempt is still stopping. Try again in a moment.' })
  }
  // Again after the await, so nothing can start between this check and createRun.
  requireRunAction(run.id, 'runAgain')

  const again = createRun({
    projectId: project.id,
    sessionId: session.id,
    workflow: workflow.name,
    workflowId: workflow.id,
    title: run.title,
    trigger: 'manual',
    objectId: run.objectId,
    actor: run.actor,
    branch: session.branch ?? project.defaultBranch,
    inputs: run.inputs,
    steps: validated.data,
    resetCheckout: true,
    startSha: run.startSha,
    endSha: run.endSha,
  })

  dispatchRuns()

  return again
})
