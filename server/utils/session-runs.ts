import type { Project, Run, Session } from '#server/db/schema'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { createRun, sessionHasRuns } from '#server/stores/runs'
import { emptyInputs, type TriggerInputs } from '#server/utils/inputs'
import type { Step } from '#shared/utils/workflow'

export function queueSessionRun(project: Project, session: Session, preview: boolean, task?: { name: string, steps: Step[], inputs: TriggerInputs }): Run {
  const name = task?.name ?? (sessionHasRuns(session.id)
    ? 'Boot preview'
    : preview ? 'New Preview Session' : 'New Code Session')
  const run = createRun({
    projectId: project.id,
    sessionId: session.id,
    workflow: name,
    workflowId: null,
    trigger: 'manual',
    branch: session.branch ?? project.defaultBranch,
    inputs: task?.inputs ?? emptyInputs('manual'),
    steps: [
      ...(preview ? [{ type: 'ddev-start' as const, id: 'boot-preview' }] : []),
      ...(task?.steps ?? []),
    ],
  })
  dispatchRuns()
  return run
}
