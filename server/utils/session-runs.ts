import type { Project, Run, Session } from '#server/db/schema'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { createRun, retryEndedRun, sessionHasRuns } from '#server/stores/runs'
import { requireProject } from '#server/stores/projects'
import { lastSuccessfulSessionStep } from '#server/stores/run-steps'
import { emptyInputs, type TriggerInputs } from '#server/utils/inputs'
import { requireSessionFacts, type CurrentSession } from '#server/utils/session-actions'
import { startUnfinished } from '#shared/utils/session'
import type { Step } from '#shared/utils/workflow'

export function queueSessionRun(project: Project, session: Session, preview: boolean, task?: { name: string, steps: Step[], inputs: TriggerInputs }): Run {
  const name = task?.name ?? (sessionHasRuns(session.id)
    ? preview ? 'Boot preview' : 'Checkout'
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
      // With the setup commands of the boot it replaces, if there was one.
      ...(preview ? [{ ...lastSuccessfulSessionStep(session.id, 'ddev-start')?.params, type: 'ddev-start' as const, id: 'boot-preview' }] : []),
      ...(task?.steps ?? []),
    ],
  })
  dispatchRuns()
  return run
}

// Answers whether the environment takes a run to start. One that is only stopped or archived is brought back without.
export function queueEnvStart({ session, run, facts }: CurrentSession): boolean {
  if (startUnfinished(facts)) {
    retryEndedRun(run.id)
    dispatchRuns()
    return true
  }
  if (facts.envState !== 'down') return false
  queueSessionRun(requireProject(session.projectId), session, facts.preview !== 'none')
  return true
}

// A turn brings a stopped or archived environment back itself. With none left, it waits behind the run that sets up a fresh one.
export function queueEnvForTurn(sessionId: number): void {
  const current = requireSessionFacts(sessionId)
  if (current.facts.envState === 'down' && !current.facts.working) queueEnvStart(current)
}
