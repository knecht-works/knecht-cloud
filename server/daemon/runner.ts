import { setTimeout as sleep } from 'node:timers/promises'
import type { Project, Run, Session } from '#server/db/schema'
import { COMPOSITE_CHILD_KEYS, defaultStepTimeout, isComposite, isCompositeType, STEP_META_KEYS, type CompositeStep, type Step } from '#shared/utils/workflow'
import { getWorkflow } from '#server/workflows'
import { actionFor, type ActionError, type ActionRuntime, type RegisteredAction } from '#server/workflows/actions'
import { createContext, evalConditions, renderStepParams, resolveLoopItems, type RunContext } from '#server/workflows/context'
import { formatEnvSummary } from '#shared/utils/env-spec'
import { runWorkspacePath } from '#shared/utils/routes'
import { sessionCheckoutDir, sessionSandboxName } from '#server/utils/storage'
import { gitProvider } from '#server/git'
import { dashboardOrigin } from '#server/utils/origin'
import { agentRepliedSince, describeObject, reopenSession, setObjectlessSessionStatus, stopCancelledEnv, stopEnvIfDone, stopUnattendedEnv, workObject } from '#server/utils/sessions'
import { getIntegration, type CommentAuthor } from '#server/integrations'
import { handBackObject, takeObject } from '#server/integrations/assignee'
import { addressee } from '#server/integrations/capabilities'
import { checkoutHead, discardAttempt, prepareSessionCheckout } from '#server/daemon/git'
import { refreshFramework } from '#server/utils/framework'
import { configureSessionEnv } from '#server/daemon/ddev'
import { applyEnvDefinition, markCheckedOut, reviveEnv } from '#server/daemon/envs'
import { closeSessionOpencodeServer } from '#server/daemon/opencode-server'
import { sessionSandbox, stopRunProcesses } from '#server/daemon/session-sandbox'
import { getProject } from '#server/stores/projects'
import { getWorkflowRow } from '#server/stores/workflows'
import { getSessionRow, updateSession, sessionBase, touchSessionPreview } from '#server/stores/sessions'
import { appendRunLog, claimQueuedRun, failInterruptedRuns, failQueuedRun, finishRunningRun, getRun, runLogBytes, updateRun } from '#server/stores/runs'
import { diagnoseRunFailure } from '#server/daemon/failure-diagnosis'
import { stepTimeout } from '#server/daemon/step-timeout'
import { listTopLevelWorkflowSteps, listWorkflowStepOutputs, createRunStep, resumePoint, updateRunStep, replaceWorkflowStepsFrom, type NewRunStep } from '#server/stores/run-steps'

const MAX_OUTPUT_BYTES = 64 * 1024

const controllers = new Map<number, AbortController>()

export function isRunExecuting(runId: number): boolean {
  return controllers.has(runId)
}

export function cancelRun(runId: number): boolean {
  const controller = controllers.get(runId)
  if (!controller) return false
  controller.abort()
  return true
}

export async function startRun(runId: number, project: Project): Promise<void> {
  const run = getRun(runId)
  if (!run) return
  const log = (text: string) => appendRunLog(runId, text)
  const session = getSessionRow(run.sessionId)
  const steps = pinnedSteps(run)
  if (!session || !steps) {
    log(session ? `\nThe workflow of this run no longer exists\n` : `\nSession ${run.sessionId} no longer exists\n`)
    if (failQueuedRun(runId)) await endRun(runId)
    return
  }

  if (!claimQueuedRun(runId)) return
  const controller = new AbortController()
  controllers.set(runId, controller)
  try {
    const failure = await execRun(run, steps, session, project, controller.signal).then(() => null, (e: Error) => e)
    if (controller.signal.aborted) await stopRunProcesses(session.id, runId).catch(() => {})
    if (failure || controller.signal.aborted) await recordAttemptEnd(run)
    // Read only here: a cancel counts until the run has ended, also after its last step.
    const status = controller.signal.aborted ? 'cancelled' : failure ? 'failed' : 'success'
    log(status === 'success' ? `\n✓ Done\n` : `\n✗ ${status === 'cancelled' ? 'Cancelled' : failure?.message}\n`)
    finishRunningRun(runId, status)
    await endRun(runId, status === 'failed' ? diagnoseRunFailure(runId) : undefined)
    if (status === 'cancelled') stopCancelledEnv(session)
  }
  catch (e) {
    finishRunningRun(runId, 'failed')
    log(`\nRunner crashed: ${(e as Error).message}\n`)
  }
  finally {
    controllers.delete(runId)
    touchSessionPreview(session.id)
  }
}

// Pinned so the run is immune to workflow edits mid-queue.
function pinnedSteps(run: Run): Step[] | undefined {
  if (run.steps) return run.steps
  const steps = run.workflowId ? getWorkflow(run.workflowId)?.steps : undefined
  if (steps) updateRun(run.id, { steps })
  return steps
}

// Run again discards the attempt's commits only while the checkout still ends where the attempt left it.
// An attempt without a step left nothing there.
async function recordAttemptEnd(run: Pick<Run, 'id' | 'sessionId'>): Promise<void> {
  if (!listTopLevelWorkflowSteps(run.id).length) return
  updateRun(run.id, { endSha: await checkoutHead(sessionCheckoutDir(run.sessionId)) })
}

// What the end of a workflow run sets off, whoever ended it: its executor, a cancel while it was queued, or a restart.
export async function endRun(runId: number, diagnosed?: Promise<void>): Promise<void> {
  const run = getRun(runId)
  const session = run && getSessionRow(run.sessionId)
  // Retried meanwhile: the next attempt ends the work.
  if (!run || !session || run.status === 'queued' || run.status === 'running') return
  // Nobody asked for an unattended run's session, so nobody would mark it done. A failure stays open to be seen.
  if (run.status === 'success' && isUnattended(run)) setObjectlessSessionStatus(session, 'closed')
  const holder = await handBackObject(runId)
  if (run.status !== 'cancelled') await notifyRunFinished(run, run.status, holder)
  if (isUnattended(run)) void stopEnvAfter(run, diagnosed)
}

// The diagnosis reads the output of the env's containers, which a stop removes: every stop at a run's end waits for it.
async function stopEnvAfter(run: Run, diagnosed: Promise<void> | undefined): Promise<void> {
  await diagnosed
  const session = getSessionRow(run.sessionId)
  if (!session) return
  if (run.status === 'failed') stopUnattendedEnv(session)
  stopEnvIfDone(session.id)
}

// Not diagnosed: the cause is known.
export function recoverRuns(error: string): void {
  for (const run of failInterruptedRuns(`\n✗ ${error}\n`)) {
    recordAttemptEnd(run).then(() => endRun(run.id))
      .catch(e => console.error(`[runner] ending the interrupted run ${run.id} failed:`, e))
  }
}

function isUnattended(run: Run): boolean {
  return !!run.triggerId && run.trigger !== 'manual'
}

async function execRun(run: Run, steps: Step[], session: Session, project: Project, signal: AbortSignal): Promise<void> {
  const runId = run.id
  const log = (text: string) => appendRunLog(runId, text)
  touchSessionPreview(session.id)
  if (!isUnattended(run)) reopenSession(session)
  await takeObject(session, runId, project, log)

  const resume = resumePoint(runId)
  if (resume.tailRowId !== null) {
    replaceWorkflowStepsFrom(runId, resume.tailRowId)
  }
  if (resume.fromIndex > 0 || resume.tailRowId !== null) {
    log(`\n↻ Retrying from step ${resume.fromIndex + 1}\n`)
  }

  const sessionId = session.id
  // A stopped preview waits for a step that needs it. A boot step boots a stopped code session
  // itself, and a workspace started first would only show as up until the boot removes it.
  const bootsNext = steps[resume.fromIndex]?.type === 'ddev-start'
  if (session.envState === 'archived' || (session.envState === 'stopped' && session.tier === 'code' && !bootsNext)) {
    log(`▶ Bringing the session back\n`)
    await reviveEnv(sessionId, log, { bootLostPreview: false })
  }
  log(`▶ Preparing isolated checkout\n`)
  const credentials = await gitProvider(project).credentials(project)
  const base = sessionBase(session, project)
  const branch = session.branch ?? run.branch ?? base
  const dir = await prepareSessionCheckout(project, sessionId, credentials, log, branch, base)
  await markCheckedOut(sessionId)
  if (!run.startSha) updateRun(runId, { startSha: await checkoutHead(dir) })
  if (branch === project.defaultBranch) {
    // The run does not depend on it; the next default-branch run retries.
    refreshFramework(project).catch(() => {})
  }

  // urlMode is pinned on the first run: the proxy must match the env baked into
  // the environment even if the project setting changes later.
  const urlMode = session.urlMode ?? project.urlMode
  const { env, warnings, injected, devServerPort, changed } = await configureSessionEnv(dir, project, sessionId, urlMode)
  updateSession(sessionId, {
    previewHosts: env.hosts.value,
    urlMode,
    previewPort: devServerPort,
    branch,
  })
  log(`Environment: ${sessionSandboxName(sessionId)} (${formatEnvSummary(env)}, +${injected} env var(s))\n`)
  for (const warning of warnings) log(`Warning: ${warning}\n`)
  if (changed && session.envState === 'up') {
    log(`Environment definition changed: applying it\n`)
    await applyEnvDefinition(sessionId, log)
  }

  const ctx = createContext(runId, project, run.inputs ?? {})
  replayOutputs(runId, ctx)
  const rt: ActionRuntime = {
    runId,
    sessionId,
    project,
    checkoutDir: dir,
    ctx,
    log,
    signal,
    sandbox: sessionSandbox(sessionId, log, signal, runId),
  }
  if (run.resetCheckout && resume.fromIndex === 0) {
    log(`▶ Discarding the changes of the previous attempt\n`)
    const { exec, release } = await rt.sandbox.withoutPreview()
    const startSha = await discardAttempt({ ...rt.sandbox, exec }, run.startSha, run.endSha, credentials, log).finally(release)
    updateRun(runId, { startSha })
  }
  await execSteps(runId, steps, ctx, rt, {}, resume.fromIndex)
    .finally(() => closeSessionOpencodeServer(sessionId).catch(() => {}))
}

function replayOutputs(runId: number, ctx: RunContext): void {
  for (const row of listWorkflowStepOutputs(runId)) {
    if (!row.outputs) continue
    ctx.steps[row.stepId] = row.outputs
    const type = row.type as Step['type']
    const legacyKey = isCompositeType(type) ? undefined : actionFor(type).legacyKey
    if (legacyKey) ctx[legacyKey] = row.outputs
  }
}

interface StepScope {
  parentStepId?: string
  iteration?: number
  collect?: Record<string, unknown>
}

async function execSteps(
  runId: number,
  steps: Step[],
  ctx: RunContext,
  rt: ActionRuntime,
  scope: StepScope = {},
  startIndex = 0,
): Promise<void> {
  for (const [index, step] of steps.entries()) {
    if (index < startIndex) continue
    rt.signal.throwIfAborted()
    const outputs = await execStep(runId, index, step, ctx, rt, scope)
    if (outputs && step.id) {
      // Pre-id templates ({{ pr.url }}) still read the top-level key.
      ctx.steps[step.id] = outputs
      if (scope.collect) scope.collect[step.id] = outputs
      const legacyKey = isComposite(step) ? undefined : actionFor(step.type).legacyKey
      if (legacyKey) ctx[legacyKey] = outputs
    }
  }
}

async function runComposite(
  runId: number,
  step: CompositeStep,
  ctx: RunContext,
  rt: ActionRuntime,
  scope: StepScope,
): Promise<Record<string, unknown>> {
  if (step.type === 'if') {
    const matched = evalConditions(step.conditions, ctx)
    rt.log(`\n▶ if: conditions ${matched ? 'matched → then' : 'not matched → else'}\n`)
    const branch = matched ? step.then : step.else
    await execSteps(runId, branch, ctx, rt, { parentStepId: step.id, iteration: scope.iteration, collect: scope.collect })
    return { matched }
  }

  const items = resolveLoopItems(step.items, ctx)
  rt.log(`\n▶ loop: ${items.length} iteration(s)\n`)
  const results: Record<string, unknown>[] = []
  const prevLoop = ctx.loop
  try {
    for (const [index, item] of items.entries()) {
      ctx.loop = { item, index }
      const collect: Record<string, unknown> = {}
      await execSteps(runId, step.steps, ctx, rt, { parentStepId: step.id, iteration: index, collect })
      results.push(collect)
    }
  }
  finally {
    ctx.loop = prevLoop
  }
  return { results, count: items.length }
}

async function execStep(
  runId: number,
  index: number,
  step: Step,
  ctx: RunContext,
  rt: ActionRuntime,
  scope: StepScope,
): Promise<Record<string, unknown> | undefined> {
  // Not rendered up front: a composite's conditions and items must see the live context.
  const action = isComposite(step) ? null : actionFor(step.type)
  const rendered = action ? renderStepParams(step, ctx, action.rawParams) : step
  // Read the offset before inserting: the action's banner must be the first bytes at it.
  const logStart = runLogBytes(runId)
  const rowId = createRunStep({
    runId,
    stepIndex: index,
    stepId: step.id ?? `i${index}`,
    type: step.type,
    params: stepParams(rendered),
    parentStepId: scope.parentStepId,
    iteration: scope.iteration,
    logStart,
    startedAt: new Date(),
  })

  const finalize = (patch: StepRowPatch) =>
    updateRunStep(rowId, { ...patch, finishedAt: new Date() })

  const maxAttempts = Math.max(1, step.retry?.attempts ?? 1)
  let backoffSeconds = 0
  let attempt = 0
  while (true) {
    try {
      if (backoffSeconds) await sleep(backoffSeconds * 1000, undefined, { signal: rt.signal })
      attempt++
      const outputs = capOutputs(action
        ? await runActionTimed(action, withTemplateParams(rendered, step, action), rt, step.timeoutSeconds ?? defaultStepTimeout(step.type))
        : await runComposite(runId, step as CompositeStep, ctx, rt, scope))
      // A cancelled `docker exec` client can exit 0 while its command still runs in the container.
      rt.signal.throwIfAborted()
      finalize({ status: 'success', outputs, attempt })
      return outputs
    }
    catch (e) {
      const error = (e as Error).message
      if (rt.signal.aborted) {
        finalize({ status: 'cancelled', attempt, error: null })
        throw e
      }
      if (attempt < maxAttempts) {
        backoffSeconds = (step.retry?.backoffSeconds ?? 0) * 2 ** (attempt - 1)
        rt.log(`\nStep failed (attempt ${attempt}/${maxAttempts}): ${error}. Retrying in ${backoffSeconds}s\n`)
        updateRunStep(rowId, { error, attempt })
        continue
      }
      const failOutputs = capOutputs((e as ActionError).outputs)
      finalize({ status: 'failed', error, attempt, outputs: failOutputs })
      if (step.continueOnError) {
        rt.log(`\nStep failed: ${error}. Continuing (continue on error)\n`)
        return failOutputs
      }
      throw e
    }
  }
}

// The race fails the attempt even when an action ignores its signal.
// A timeout is an ordinary failure; only rt.signal marks a cancel.
function runActionTimed(
  action: RegisteredAction,
  step: Step,
  rt: ActionRuntime,
  timeoutSeconds: number,
): Promise<Record<string, unknown> | undefined> {
  const timeout = stepTimeout(timeoutSeconds)
  const signal = AbortSignal.any([rt.signal, timeout.signal])
  const timedRt: ActionRuntime = {
    ...rt,
    signal,
    sandbox: sessionSandbox(rt.sessionId, rt.log, signal, rt.runId),
  }
  return new Promise((resolve, reject) => {
    const onTimeout = () => reject(new Error(`Step timed out after ${timeoutSeconds}s`))
    timeout.signal.addEventListener('abort', onTimeout, { once: true })
    timeout.run(() => action.run(step, timedRt))
      .then(resolve, reject)
      .finally(() => {
        timeout.signal.removeEventListener('abort', onTimeout)
        timeout.clear()
      })
  })
}

type StepRowPatch = Partial<NewRunStep>

// The rendered copy stays the step's display params; the action renders these from rt.ctx itself.
function withTemplateParams(rendered: Step, template: Step, action: RegisteredAction): Step {
  if (!action.templateParams) return rendered
  const raw = template as unknown as Record<string, unknown>
  return { ...rendered, ...Object.fromEntries(action.templateParams.map(key => [key, raw[key]])) } as Step
}

function stepParams(step: Step): Record<string, unknown> {
  const skip = new Set<string>(STEP_META_KEYS)
  if (isComposite(step)) for (const key of COMPOSITE_CHILD_KEYS[step.type]) skip.add(key)
  return Object.fromEntries(Object.entries(step).filter(([key]) => !skip.has(key)))
}

function capOutputs(outputs: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!outputs) return undefined
  const size = Buffer.byteLength(JSON.stringify(outputs))
  if (size > MAX_OUTPUT_BYTES) {
    throw new Error(`Step outputs too large (${size} bytes > ${MAX_OUTPUT_BYTES}): keep large data in the sandbox filesystem and pass a path instead`)
  }
  return outputs
}

// The integration's own write-back on the object (a ticket gets the PR link as a comment);
// the workflow's replies toggle covers it like every other reply.
async function notifyRunFinished(run: Run, status: 'success' | 'failed', holder: CommentAuthor | null): Promise<void> {
  const project = getProject(run.projectId)
  const object = workObject(run.sessionId, run.objectId)
  if (!object || !project) return
  const integration = getIntegration(object.integration)
  if (!integration.runResult) return
  if (status === 'success' && !run.prUrl) return
  // The agent's own reply already says what happened.
  if (status === 'success' && agentRepliedSince(run.sessionId, run.startedAt ?? run.createdAt)) return
  const workflow = run.workflowId ? getWorkflowRow(run.workflowId) : undefined
  if (workflow && !workflow.repliesEnabled) return
  try {
    const { noun } = integration.runResult
    await integration.capabilities.comment(project, object, status === 'success'
      ? `I opened a pull request for this ${noun}: ${run.prUrl}`
      : `I could not finish the run for this ${noun}: ${dashboardOrigin()}${runWorkspacePath(project.id, run.id)}`, addressee(holder ?? run.actor))
  }
  catch (e) {
    appendRunLog(run.id, `Could not report the result on ${describeObject(object)}: ${(e as Error).message}\n`)
  }
}
