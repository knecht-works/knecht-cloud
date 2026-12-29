import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execa } from 'execa'
import ignore from 'ignore'
import type { NewSession, Project, Session } from '#server/db/schema'
import type { EnvState, EnvTransition, SessionTier } from '#shared/utils/session'
import { projectEnv, REPO_CONFIG_FILE, type EnvSource, type ResolvedEnv } from '#shared/utils/env-spec'
import { capacityLimits, getSettings } from '#server/utils/settings'
import { gitProvider } from '#server/git'
import { partialArchive, removePartialArchives, removeTree, replaceFile, sessionArchiveDir, sessionCheckoutDir, sessionSandboxName, unlockTree } from '#server/utils/storage'
import { checkoutEnv, configureSessionEnv } from '#server/daemon/ddev'
import { archiveDbVolume, archivedDbVolume, cloneDbBase, removeArchivedDb, removeDbVolumes, restoreDbVolume, sessionDbBase, type ReadyDbBase } from '#server/daemon/db-base'
import { devServerNote, devServerOutput, startDevServer, stopDevServer, waitForDevServer } from '#server/daemon/dev-server'
import { prepareSessionCheckout } from '#server/daemon/git'
import { ensureWorkspaceUp, removeWorkspace, runOnCheckout } from '#server/daemon/workspace'
import { envStackRunning, forgetPreview, removeEnvStack, runTag, startEnvStack, stopEnvStack, streamInSandbox, webContainerName } from '#server/daemon/sandbox'
import { prepareMountPoints, removeSandboxTree, restoreCoveredFiles } from '#server/daemon/sandbox-files'
import { warmPreviewCertificates } from '#server/utils/preview-certs'
import { getProject } from '#server/stores/projects'
import { getSessionRow, listSessionsInEnvState, listSessionsWithEnvOperation, moveSession, sessionBase, sessionHasActiveWork, sessionHasRunningWork, updateSession, touchSessionPreview } from '#server/stores/sessions'
import { listSessionRunIds } from '#server/stores/runs'
import { archiveRunLogs } from '#server/utils/run-logs'
import { lastSuccessfulSessionStep, sessionsWithSuccessfulStep } from '#server/stores/run-steps'
import { bootSlot, withBootSlot } from '#server/daemon/boot-gate'
import { webContainerFailure } from '#server/daemon/web-container'
import { abortOperation, asOperation, cancelOperation, envOperation, inMailbox, mailboxDrained, operationSignal, relabelOperation, showWaiting } from '#server/daemon/session-env'
import { closeSessionOpencodeServer } from '#server/daemon/opencode-server'
import { untimed } from '#server/daemon/step-timeout'

export { envOperation as envTransition } from '#server/daemon/session-env'

type EnvEvent = 'checkOut' | 'boot' | 'failBoot' | 'dropPreview' | 'start' | 'stop' | 'archive' | 'restore' | 'expire'

const EVENTS: Record<EnvEvent, { from: EnvState[], to: Partial<NewSession> & { envState: EnvState } }> = {
  checkOut: { from: ['down'], to: { envState: 'up' } },
  // From stopped too: a failed boot leaves the session stopped, and a step retry boots it again.
  boot: { from: ['up', 'stopped', 'archived'], to: { envState: 'up', tier: 'preview' } },
  // A failed boot or reboot: a visit would only run into the same failure again.
  failBoot: { from: ['up', 'stopped'], to: { envState: 'stopped', wakeOnVisit: false } },
  // Its database is gone, so the next start boots it fully, like after an expired archive.
  dropPreview: { from: ['up', 'stopped'], to: { envState: 'stopped', tier: 'code', wakeOnVisit: false } },
  start: { from: ['stopped'], to: { envState: 'up' } },
  stop: { from: ['up'], to: { envState: 'stopped' } },
  archive: { from: ['stopped'], to: { envState: 'archived' } },
  restore: { from: ['archived'], to: { envState: 'up' } },
  // Or the boot step treats the session as already booted. Without a checkout, no turn can use an answer.
  expire: { from: ['archived'], to: { envState: 'down', tier: 'code', agentRequests: [] } },
}

// Read inside the transition: the listing that picked the session may be stale by now.
function stillIn(sessionId: number, state: EnvState): boolean {
  return getSessionRow(sessionId)?.envState === state
}

function tryEnvEvent(sessionId: number, event: EnvEvent, patch: Partial<NewSession> = {}): boolean {
  const { from, to } = EVENTS[event]
  const seen = to.envState === 'up' ? { previewLastSeen: new Date(), wakeOnVisit: true } : {}
  return moveSession(sessionId, from, { ...seen, ...to, ...patch })
}

function envEvent(sessionId: number, event: EnvEvent, patch: Partial<NewSession> = {}): void {
  if (!tryEnvEvent(sessionId, event, patch)) {
    throw new Error(`Session ${sessionId} is ${getSessionRow(sessionId)?.envState ?? 'gone'}, so it cannot ${event}`)
  }
}

// The checkout exists from here on, so the session takes part in the idle lifecycle.
export async function markCheckedOut(sessionId: number): Promise<void> {
  await inMailbox(sessionId, null, async () => tryEnvEvent(sessionId, 'checkOut'))
}

const PREVIEW_CAP_RECHECK_MS = 5000

// Admitted, but not yet up as a preview: the count has to include them or two boots share the last place.
const startingPreviews = new Set<number>()

function runningPreviews(): Map<number, Date | null> {
  const running = new Map<number, Date | null>()
  for (const s of listSessionsInEnvState('up')) {
    if (s.tier === 'preview') running.set(s.id, s.previewLastSeen)
  }
  for (const id of startingPreviews) running.set(id, null)
  return running
}

export function runningPreviewCount(): number {
  return runningPreviews().size
}

// Not queued work: it waits for a run slot, which the boot asking for this place may hold.
function inUse(sessionId: number): boolean {
  return startingPreviews.has(sessionId) || !!envOperation(sessionId) || sessionHasRunningWork(sessionId)
}

// A session that already counts as a running preview keeps its place.
async function previewSlot(sessionId: number, log: (text: string) => void, signal?: AbortSignal): Promise<() => void> {
  if (runningPreviews().has(sessionId)) return () => {}
  await untimed(() => admitPreview(sessionId, log, signal))
  return () => {
    startingPreviews.delete(sessionId)
  }
}

async function admitPreview(sessionId: number, log: (text: string) => void, signal: AbortSignal | undefined): Promise<void> {
  // Tried and still up: it came back into use while its stop was queued.
  const spared = new Set<number>()
  let stopShowing: (() => void) | undefined
  try {
    while (true) {
      signal?.throwIfAborted()
      const limit = capacityLimits().maxRunningPreviews
      const running = runningPreviews()
      if (running.size < limit) {
        startingPreviews.add(sessionId)
        return
      }
      const [oldest] = [...running]
        .filter(([id]) => !spared.has(id) && !inUse(id))
        .sort(([, a], [, b]) => (a?.getTime() ?? 0) - (b?.getTime() ?? 0))
      if (oldest) {
        const [id, lastActivity] = oldest
        log(`\n▶ ${running.size} of ${limit} previews are running: stopping the one unused the longest (session ${id})\n`)
        await stopEnv(id, { idleBefore: new Date((lastActivity?.getTime() ?? 0) + 1) }).catch(() => {})
        if (stillIn(id, 'up')) spared.add(id)
        continue
      }
      if (!stopShowing) {
        stopShowing = showWaiting(sessionId)
        log(`\n▶ Waiting for a free preview: ${running.size} of ${limit} are running and all of them are in use\n`)
      }
      spared.clear()
      await pause(PREVIEW_CAP_RECHECK_MS, signal)
    }
  }
  finally {
    stopShowing?.()
  }
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

export interface BootPlan {
  dbBase?: ReadyDbBase | null
  dbArchive?: string | null
  projectCommands: string
  projectCommandsSource?: EnvSource
  stepCommands?: string
  log?: (text: string) => void
  signal?: AbortSignal
  runId?: number
  // False leaves the dev server stopped, for whoever runs the boot commands by hand.
  startDevServer?: boolean
  // After a failed command the containers stay up, for the agent to look for the cause in them.
  keepRunning?: boolean
}

// The plan is made inside the operation: waiting for the project's base database already counts as booting.
export function bootSessionEnv(sessionId: number, plan: () => Promise<BootPlan>): Promise<void> {
  return inMailbox(sessionId, 'booting', async () => bootEnv(sessionId, await plan()))
}

// A half-booted stack would otherwise idle until the reaper reclaims it. The workspace of an up
// code session keeps running until the boot is done, so a cancel leaves the session as it was.
export async function bootEnv(sessionId: number, bootPlan: BootPlan): Promise<void> {
  const signals = [bootPlan.signal, operationSignal(sessionId)].filter(s => !!s)
  const plan = { ...bootPlan, signal: signals.length ? AbortSignal.any(signals) : undefined }
  const before = getSessionRow(sessionId)
  const log = plan.log ?? (() => {})
  const exec = async (command: string[], env?: Record<string, string>) => (await streamInSandbox(sessionId, command, log, env, plan.signal)).code
  const silentExec = async (command: string[]) => (await streamInSandbox(sessionId, command, () => {}, undefined, plan.signal)).code
  // The dev server stays untagged: it outlives the run that started it.
  const runExec = (command: string[]) => exec(command, plan.runId === undefined ? undefined : runTag(plan.runId))
  const releasePreviewSlot = await previewSlot(sessionId, log, plan.signal)
  const releaseBootSlot = await bootSlot(sessionId, log, plan.signal).catch((e) => {
    releasePreviewSlot()
    throw e
  })
  warmPreviewCertificates(sessionId)
  const showStopping = () => relabelOperation(sessionId, 'booting', 'stopping')
  plan.signal?.addEventListener('abort', showStopping, { once: true })
  const since = new Date()
  let started = false
  const enterPreview = async () => {
    await closeSessionOpencodeServer(sessionId).catch(() => {})
    await removeWorkspace(sessionId)
    envEvent(sessionId, 'boot')
  }
  try {
    if (plan.dbArchive) {
      log(`\n▶ Restoring the archived database\n`)
      await restoreDbVolume(sessionId, plan.dbArchive)
    }
    else if (plan.dbBase) {
      log(`\n▶ Copying the database from the project's base (${plan.dbBase.database})\n`)
      await cloneDbBase(sessionId, plan.dbBase)
    }
    plan.signal?.throwIfAborted()
    await startStack(sessionId, log, plan.signal)
    started = true
    const port = getSessionRow(sessionId)?.previewPort
    if (port != null) await stopDevServer(silentExec)
    if (plan.projectCommands.trim()) log(`\nBoot commands (${plan.projectCommandsSource === REPO_CONFIG_FILE ? REPO_CONFIG_FILE : 'project settings'}):\n`)
    await runSetupCommands(plan.projectCommands, c => runExec(['bash', '-lc', c]), log, plan.signal)
    if (plan.stepCommands?.trim()) log(`\nAdditional setup commands (this workflow's boot step):\n`)
    await runSetupCommands(plan.stepCommands, c => runExec(['bash', '-lc', c]), log, plan.signal)
    if (port != null && plan.startDevServer !== false) {
      log(`\n▶ Starting the dev server on port ${port}\n`)
      const devServerSince = new Date()
      try {
        await startDevServer(exec)
        await waitForDevServer(sessionId, port, plan.signal)
      }
      catch (e) {
        const output = await devServerOutput(sessionId, devServerSince).catch(() => '')
        if (output.trim()) log(`\n▶ Dev server output (last lines)\n${output.trimEnd()}\n`)
        throw e
      }
      const note = await devServerNote(sessionId)
      if (note) log(`\n${note}\n`)
    }
    plan.signal?.throwIfAborted()
    await enterPreview()
  }
  catch (e) {
    if (started && plan.keepRunning && !plan.signal?.aborted) {
      await enterPreview()
      throw e
    }
    const byCancel = cancelled(plan.signal) && !!getSessionRow(sessionId)
    if (!byCancel) log(await webContainerFailure(sessionId, since, { startFailed: !started }).catch(() => ''))
    // Back to before its first boot, a code session has no database to keep, and a retry must not start on half of one.
    await (byCancel && before?.tier === 'code' ? removeEnvStack(sessionId) : stopEnvStack(sessionId)).catch(() => {})
    // A failed boot leaves nothing running.
    if (!byCancel || before?.tier !== 'code') {
      await removeWorkspace(sessionId).catch(() => {})
      tryEnvEvent(sessionId, 'failBoot')
    }
    if (byCancel && getSessionRow(sessionId)?.envState === before?.envState) log(`\n▶ Boot cancelled, the environment is back to how it was\n`)
    throw e
  }
  finally {
    plan.signal?.removeEventListener('abort', showStopping)
    releaseBootSlot()
    releasePreviewSlot()
  }
}

// A step timeout aborts the same signal, but it is a failure.
function cancelled(signal: AbortSignal | undefined): boolean {
  return !!signal?.aborted && signal.reason?.name !== 'TimeoutError'
}

async function runSetupCommands(
  commands: string | undefined,
  exec: (command: string) => Promise<number>,
  log: (text: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const lines = (commands ?? '').split('\n').map(l => l.trim()).filter(Boolean)
  for (const command of lines) {
    signal?.throwIfAborted()
    log(`\n▶ ${command}\n`)
    const code = await exec(command)
    if (code !== 0) throw new Error(`'${command}' exited with code ${code}`)
  }
}

// Also applies a changed environment definition or new mounts.
export function rebootEnv(sessionId: number, log?: (text: string) => void, signal?: AbortSignal): Promise<void> {
  return inMailbox(sessionId, 'rebooting', () => reboot(sessionId, log, signal))
}

async function reboot(sessionId: number, log?: (text: string) => void, callerSignal?: AbortSignal): Promise<void> {
  // Regenerate first, or the reboot runs on the original boot's compose override.
  const session = getSessionRow(sessionId)
  const project = session && getProject(session.projectId)
  if (!session) throw new Error('Session not found')
  // Callers check the state before queueing: an archive may have come in between.
  if (session.envState === 'archived' || session.envState === 'down') throw new Error(`Session ${sessionId} is ${session.envState}, so it cannot reboot`)
  const signal = AbortSignal.any([callerSignal, operationSignal(sessionId)].filter(s => !!s))
  await closeSessionOpencodeServer(sessionId).catch(() => {})
  const releasePreviewSlot = session.tier === 'preview' ? await previewSlot(sessionId, () => {}, signal) : () => {}
  try {
    if (project) await configureEnv(session, project)
    signal.throwIfAborted()
    await startSandbox(sessionId, session.tier, true, log, signal)
    signal.throwIfAborted()
    if (!tryEnvEvent(sessionId, 'start')) touchSessionPreview(sessionId)
  }
  catch (e) {
    // Whatever started goes again, and the session ends stopped.
    await (session.tier === 'preview' ? stopEnvStack(sessionId) : removeWorkspace(sessionId)).catch(() => {})
    tryEnvEvent(sessionId, cancelled(signal) ? 'stop' : 'failBoot')
    throw e
  }
  finally {
    releasePreviewSlot()
  }
}

// A rebuild starts with this, then boots like the first time. The dump comes first: while
// it is not ready or the drop is cancelled, the running preview stays as it was.
export function dropPreview(sessionId: number, log: (text: string) => void, signal?: AbortSignal): Promise<void> {
  return inMailbox(sessionId, 'booting', async () => {
    const session = getSessionRow(sessionId)
    const project = session && getProject(session.projectId)
    if (!session || !project) throw new Error('Session or project not found')
    const cancel = AbortSignal.any([signal, operationSignal(sessionId)].filter(s => !!s))
    await configureEnv(session, project)
    if (project.dbDumpPath) await sessionDbBase(project.id, sessionCheckoutDir(sessionId), log, cancel)
    cancel.throwIfAborted()
    await closeSessionOpencodeServer(sessionId).catch(() => {})
    try {
      await stopEnvStack(sessionId)
      await removeDbVolumes(sessionId)
      // A restore leaves the archive behind, and the next boot would take that old snapshot.
      removeArchivedDb(sessionArchiveDir(sessionId))
    }
    finally {
      tryEnvEvent(sessionId, 'dropPreview')
    }
  })
}

async function startStack(sessionId: number, log?: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const dir = sessionCheckoutDir(sessionId)
  const session = getSessionRow(sessionId)
  const project = session && getProject(session.projectId)
  const folders = project ? checkoutEnv(dir, project, sessionId).sharedFolders.value : []
  await prepareMountPoints(dir, folders)
  await startEnvStack(sessionId, log, signal)
  await restoreCoveredFiles(webContainerName(sessionId), folders)
}

async function startSandbox(sessionId: number, tier: SessionTier, fresh: boolean, log?: (text: string) => void, signal?: AbortSignal): Promise<void> {
  if (tier === 'preview') {
    if (fresh || !await envStackRunning(sessionId)) await withBootSlot(sessionId, log ?? (() => {}), signal, () => startStack(sessionId, log, signal))
    return
  }
  if (fresh) await removeWorkspace(sessionId)
  await ensureWorkspaceUp(sessionId, log)
}

// Before every boot: the definition, or the .ddev config the agent edits, may have changed since.
async function configureEnv(session: Session, project: Project): Promise<ResolvedEnv> {
  const dir = sessionCheckoutDir(session.id)
  if (!existsSync(dir)) return projectEnv(project)
  const { env, urlMode, warnings, devServerPort } = await configureSessionEnv(dir, project, session)
  for (const warning of warnings) console.warn(`[envs] session ${session.id}: ${warning}`)
  updateSession(session.id, { previewHosts: env.hosts.value, urlMode, previewPort: devServerPort })
  return env
}

export async function rehydrateEnv(sessionId: number, log: (text: string) => void = () => {}): Promise<void> {
  await inMailbox(sessionId, 'restoring', () => restoreFromArchive(sessionId, log))
}

async function restoreFromArchive(sessionId: number, log: (text: string) => void): Promise<void> {
  const signal = operationSignal(sessionId)
  await closeSessionOpencodeServer(sessionId).catch(() => {})
  try {
    await restore(sessionId, log, signal)
  }
  catch (e) {
    // Cancelled: back to archived. The archive stays, only what was unpacked or started goes.
    if (signal?.aborted && getSessionRow(sessionId)?.envState === 'archived') await teardownSession(sessionId).catch(() => {})
    throw e
  }
}

async function restore(sessionId: number, log: (text: string) => void, signal: AbortSignal | undefined): Promise<void> {
  const session = getSessionRow(sessionId)
  const project = session && getProject(session.projectId)
  if (!session || !project) throw new Error('Session or project not found')

  const dir = sessionCheckoutDir(sessionId)
  const checkoutArchive = join(sessionArchiveDir(sessionId), 'checkout.tar.gz')
  const legacyGitArchive = join(sessionArchiveDir(sessionId), 'git.tar.gz')
  // What an earlier attempt unpacked is replaced in place.
  if (existsSync(dir)) await unlockTree(dir)
  if (existsSync(checkoutArchive)) {
    // Unpack on every attempt: a crash in between must not look like a finished restore.
    mkdirSync(dir, { recursive: true })
    await execa('tar', ['-xzf', checkoutArchive, '-C', dir])
  }
  else if (existsSync(legacyGitArchive)) {
    await restoreLegacyCheckout(sessionId, dir, legacyGitArchive)
  }
  else if (existsSync(join(dir, '.git'))) {
    // Keep the prior fallback clone.
  }
  else {
    log(`The archived state of this session is gone, so its uncommitted and unpushed work could not be restored\n`)
    const credentials = await gitProvider(project).credentials(project)
    const base = sessionBase(session, project)
    await prepareSessionCheckout(project, sessionId, credentials, log, session.branch ?? base, base)
  }
  signal?.throwIfAborted()

  // Only when the checkout has none yet: a retry must keep the live state.
  const stateArchive = join(sessionArchiveDir(sessionId), 'knecht-state.tar.gz')
  if (existsSync(stateArchive) && !existsSync(join(dir, '.knecht'))) {
    await execa('tar', ['-xzf', stateArchive, '-C', dir])
  }
  const env = await configureEnv(session, project)
  signal?.throwIfAborted()

  const bootStep = lastBootStep(sessionId)
  if (session.tier === 'preview' || bootStep) {
    await bootEnv(sessionId, {
      ...await dbSource(sessionId, project, log, signal),
      projectCommands: bootStep ? env.bootCommands.value : '',
      projectCommandsSource: env.bootCommands.source,
      stepCommands: bootStep?.commands,
    })
  }
  else {
    await ensureWorkspaceUp(sessionId, log)
    envEvent(sessionId, 'restore')
  }
}

// Archives written before checkout.tar.gz: the .git plus the staged diff. The .git came from
// the sandbox, so git runs in a container, never on the host. Not the workspace: it needs
// the env config that only the restored tree can produce.
async function restoreLegacyCheckout(sessionId: number, dir: string, gitArchive: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await execa('tar', ['-xzf', gitArchive, '-C', dir])
  // Reset and clean first, so a retry applies the patch onto the same tree.
  await runOnCheckout(sessionId, ['git', 'reset', '--hard'])
  await runOnCheckout(sessionId, ['git', 'clean', '-fdq'])
  const patch = join(sessionArchiveDir(sessionId), 'checkout.patch')
  if (existsSync(patch)) {
    await runOnCheckout(sessionId, ['git', 'apply'], readFileSync(patch, 'utf8'))
  }
}

// Aborting `signal` cancels only what this call does: an operation it still waits behind belongs to other work.
export function reviveEnv(sessionId: number, log?: (text: string) => void, { bootLostPreview = true, signal }: { bootLostPreview?: boolean, signal?: AbortSignal } = {}): Promise<void> {
  return inMailbox(sessionId, null, async () => {
    signal?.throwIfAborted()
    const cancel = () => cancelOperation(sessionId)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      await revive(sessionId, log, bootLostPreview)
    }
    finally {
      signal?.removeEventListener('abort', cancel)
    }
  })
}

// Checked once it is its turn: a stop or archive by hand that ran ahead of the visit wins.
export function wakeEnv(sessionId: number, guest: boolean): Promise<void> {
  return inMailbox(sessionId, null, async () => {
    if (guest || getSessionRow(sessionId)?.wakeOnVisit) await revive(sessionId, undefined, true)
  })
}

async function revive(sessionId: number, log: ((text: string) => void) | undefined, bootLostPreview: boolean): Promise<void> {
  const session = getSessionRow(sessionId)
  if (!session || session.envState === 'down') throw new Error('The environment did not start, so there is no checkout to work in. The log of the session shows why.')
  if (session.envState === 'archived') return asOperation(sessionId, 'restoring', () => restoreFromArchive(sessionId, log ?? (() => {})))
  if (bootLostPreview && lostPreviews([session]).has(sessionId)) return rebootLostPreview(sessionId, log)
  if (session.envState === 'stopped') return asOperation(sessionId, 'rebooting', () => reboot(sessionId, log))
  await startSandbox(sessionId, session.tier, false, log)
  touchSessionPreview(sessionId)
}

// A stopped preview stays stopped: the caller gets a workspace of its own instead.
export function reviveWithoutPreview(sessionId: number, log?: (text: string) => void): Promise<{ inWorkspace: boolean }> {
  return inMailbox(sessionId, null, async () => {
    const session = getSessionRow(sessionId)
    // A stopped session stays stopped: the run's boot step may start it next.
    if (!session || session.envState === 'archived' || (session.tier === 'code' && session.envState !== 'stopped')) {
      await revive(sessionId, log, false)
      return { inWorkspace: false }
    }
    if (session.envState === 'up' && await envStackRunning(sessionId)) {
      touchSessionPreview(sessionId)
      return { inWorkspace: false }
    }
    await ensureWorkspaceUp(sessionId, log)
    return { inWorkspace: true }
  })
}

// A code session revived meanwhile owns the workspace now, so it stays.
export function releaseWorkspace(sessionId: number): Promise<void> {
  return inMailbox(sessionId, null, async () => {
    const session = getSessionRow(sessionId)
    if (session?.tier === 'code' && session.envState === 'up') return
    await removeWorkspace(sessionId)
  })
}

export function applyEnvDefinition(sessionId: number, log: (text: string) => void): Promise<void> {
  // A transition under way boots from the regenerated definition or leaves the env down.
  if (envOperation(sessionId)) return Promise.resolve()
  return inMailbox(sessionId, null, async () => {
    const session = getSessionRow(sessionId)
    if (session?.envState !== 'up') return
    await (session.tier === 'preview' ? withBootSlot(sessionId, log, undefined, () => startStack(sessionId, log)) : removeWorkspace(sessionId))
  })
}

// An expired archive or a dropped preview resets the tier, so the next start boots it fully.
export function lostPreviews(sessions: Pick<Session, 'id' | 'tier'>[]): Set<number> {
  return sessionsWithSuccessfulStep(sessions.filter(s => s.tier === 'code').map(s => s.id), 'ddev-start')
}

function rebootLostPreview(sessionId: number, log?: (text: string) => void): Promise<void> {
  return asOperation(sessionId, 'booting', async () => {
    const session = getSessionRow(sessionId)
    const project = session && getProject(session.projectId)
    if (!session || !project) throw new Error('Session or project not found')
    const { bootCommands } = await configureEnv(session, project)
    await bootEnv(sessionId, {
      ...await dbSource(sessionId, project, log ?? (() => {}), operationSignal(sessionId)),
      projectCommands: bootCommands.value,
      projectCommandsSource: bootCommands.source,
      stepCommands: lastBootStep(sessionId)?.commands,
      log,
    })
  })
}

function lastBootStep(sessionId: number): { commands?: string } | null {
  const row = lastSuccessfulSessionStep(sessionId, 'ddev-start')
  return row ? (row.params ?? {}) as { commands?: string } : null
}

// No restart policy on containers (per-container policies leave a stack with
// add-on services half-up), so every 'up' preview gets an unconditional `ddev start`.
// A code session's workspace starts lazily on its next use.
export function reconcileEnvStates(): Promise<void> {
  const interrupted = listSessionsWithEnvOperation()
  const up = listSessionsInEnvState('up').filter(s => !s.envOperation)
  // Most recently used first: the preview cap holds across a restart, the rest wake on their next visit.
  const overCap = new Set(up.filter(s => s.tier === 'preview').slice(capacityLimits().maxRunningPreviews).map(s => s.id))
  // Every mailbox is claimed before anything else can queue on it; the sessions still go one at a time.
  let previous: Promise<void> = Promise.resolve()
  for (const { id } of [...interrupted, ...up]) {
    const prior = previous
    previous = inMailbox(id, null, async () => {
      await prior
      await reconcileSession(id, overCap.has(id))
    })
  }
  return previous
}

async function reconcileSession(sessionId: number, overCap: boolean): Promise<void> {
  const session = getSessionRow(sessionId)
  if (!session) return
  if (session.envOperation) return finishInterrupted(sessionId, session.envOperation)
  try {
    if (session.tier === 'preview' && overCap) {
      if (await envStackRunning(sessionId)) await stopEnvStack(sessionId)
      tryEnvEvent(sessionId, 'stop')
    }
    // Its last activity stays as it was, or the restart would decide which preview is stopped first.
    else if (session.tier === 'preview') {
      await withBootSlot(sessionId, () => {}, undefined, () => startStack(sessionId))
    }
    // A code session owns no ddev stack; one still running was started without its boot.
    else if (await envStackRunning(sessionId)) {
      await stopEnvStack(sessionId)
    }
  }
  catch (err) {
    forgetPreview(sessionId)
    // Whatever started goes again: the idle stop only looks at sessions that are up.
    await stopEnvStack(sessionId).catch(() => {})
    tryEnvEvent(sessionId, 'stop')
    console.error(`[envs] boot restore of session ${sessionId} failed, marked stopped:`, err)
  }
}

// An archive or expiry was already decided, so it is done again; anything else is undone to stopped.
async function finishInterrupted(sessionId: number, operation: EnvTransition): Promise<void> {
  try {
    if (operation === 'expiring') {
      await teardownSession(sessionId)
      await removeTree(sessionArchiveDir(sessionId))
      tryEnvEvent(sessionId, 'expire')
    }
    else if (operation === 'archiving') {
      // Past the snapshot, the teardown may have half-deleted the checkout: a new tar would replace the good one.
      if (!existsSync(snapshotMarker(sessionId))) await snapshotSession(sessionId)
      await teardownSession(sessionId)
      tryEnvEvent(sessionId, 'archive')
    }
    else {
      if (await envStackRunning(sessionId)) await stopEnvStack(sessionId)
      await removeWorkspace(sessionId)
      forgetPreview(sessionId)
      tryEnvEvent(sessionId, 'stop')
    }
  }
  catch (err) {
    console.error(`[envs] finishing the interrupted ${operation} of session ${sessionId} failed:`, err)
  }
  finally {
    updateSession(sessionId, { envOperation: null })
  }
}

export function stopEnv(sessionId: number, { byHand = false, idleBefore }: { byHand?: boolean, idleBefore?: Date } = {}): Promise<void> {
  return inMailbox(sessionId, 'stopping', async () => {
    const session = getSessionRow(sessionId)
    if (!session) return
    // Whatever ran ahead of it in the mailbox may have put the session back to use.
    if (idleBefore && !(session.envState === 'up' && session.previewLastSeen && session.previewLastSeen < idleBefore)) return
    if (idleBefore ? sessionHasRunningWork(sessionId) : sessionHasActiveWork(sessionId)) return
    // Any state: containers a state no longer accounts for must stay stoppable.
    await closeSessionOpencodeServer(sessionId).catch(() => {})
    if (session.tier === 'preview') {
      // `ddev stop` on an unregistered project fails and would wedge the env in 'up'.
      if (await envStackRunning(sessionId)) await stopEnvStack(sessionId)
    }
    else {
      await removeWorkspace(sessionId)
    }
    tryEnvEvent(sessionId, 'stop', byHand ? { wakeOnVisit: false } : {})
  })
}

// Stopping under a running step would SIGKILL the agent inside (exit 137).
export async function reapIdleEnvs(): Promise<void> {
  const { idleStopMinutes } = getSettings()
  const cutoff = new Date(Date.now() - idleStopMinutes * 60_000)
  for (const { id } of listSessionsInEnvState('up', { seenBefore: cutoff })) {
    try {
      if (sessionHasRunningWork(id)) {
        touchSessionPreview(id)
        continue
      }
      if (envOperation(id)) continue
      await stopEnv(id, { idleBefore: cutoff })
    }
    catch {
      // Retried on the next tick.
    }
  }
}

// A stop cut short leaves containers that neither the idle stop nor the preview limit counts.
export async function stopStrayStacks(): Promise<string[]> {
  const stopped: string[] = []
  for (const { id } of listSessionsInEnvState('stopped')) {
    if (envOperation(id) || !await envStackRunning(id)) continue
    try {
      await inMailbox(id, null, async () => {
        if (!stillIn(id, 'stopped')) return
        await stopEnvStack(id)
        stopped.push(sessionSandboxName(id))
      })
    }
    catch {
      // Retried on the next run.
    }
  }
  return stopped
}

export async function archiveStaleEnvs(): Promise<void> {
  const { previewRetentionDays } = getSettings()
  if (previewRetentionDays <= 0) return
  const cutoff = new Date(Date.now() - previewRetentionDays * 86_400_000)
  const stale = listSessionsInEnvState('stopped', { seenBefore: cutoff })
  for (const { id } of stale) {
    try {
      await archiveEnv(id)
    }
    catch (err) {
      console.error(`[envs] archiving session ${id} failed, it stays stopped:`, err)
    }
  }
}

export async function archiveEnv(sessionId: number, { byHand = false } = {}): Promise<void> {
  await inMailbox(sessionId, 'archiving', async () => {
    if (!stillIn(sessionId, 'stopped') || sessionHasActiveWork(sessionId)) return
    await snapshotSession(sessionId)
    await teardownSession(sessionId)
    envEvent(sessionId, 'archive', byHand ? { wakeOnVisit: false } : {})
    await archiveRunLogs(listSessionRunIds(sessionId)).catch((e) => {
      console.error(`[envs] archiving logs for session ${sessionId} failed:`, (e as Error).message)
    })
  })
}

function snapshotMarker(sessionId: number): string {
  return join(sessionArchiveDir(sessionId), 'snapshot.complete')
}

// A restore keeps the archive, so the marker of an earlier archive is cleared first.
async function snapshotSession(sessionId: number): Promise<void> {
  rmSync(snapshotMarker(sessionId), { force: true })
  removePartialArchives(sessionArchiveDir(sessionId))
  await snapshotCheckout(sessionId)
  await snapshotDb(sessionId)
  mkdirSync(sessionArchiveDir(sessionId), { recursive: true })
  writeFileSync(snapshotMarker(sessionId), '')
}

// The restore's boot reinstalls or regenerates these. Other ignored files (uploads, a license key, a .env) can be the only copy.
const REGENERABLE_DIRS = ['vendor', 'node_modules', 'web/cpresources', 'storage/runtime', 'storage/logs']

// Only when the root .gitignore ignores all of it and git tracks nothing in it: a committed vendor/ must survive the restore.
function regenerableIgnoredDirs(dir: string): string[] {
  const gitignore = join(dir, '.gitignore')
  const tracked = trackedPaths(dir)
  if (!existsSync(gitignore) || tracked === null) return []
  const matcher = ignore().add(readFileSync(gitignore, 'utf8'))
  const ignored = (path: string, isDir: boolean) => matcher.ignores(isDir ? `${path}/` : path)
  return REGENERABLE_DIRS.filter(name =>
    existsSync(join(dir, name))
    && (ignored(name, true) || readdirSync(join(dir, name), { withFileTypes: true }).every(e => ignored(`${name}/${e.name}`, e.isDirectory())))
    && !tracked.some(path => path.startsWith(`${name}/`)))
}

// Read from the index file, never with git. Versions 2 and 3 store each path whole; anything else counts as unreadable.
function trackedPaths(dir: string): string[] | null {
  try {
    const index = readFileSync(join(dir, '.git', 'index'))
    const version = index.readUInt32BE(4)
    if (index.toString('latin1', 0, 4) !== 'DIRC' || (version !== 2 && version !== 3)) return null
    const paths: string[] = []
    let offset = 12
    for (let i = index.readUInt32BE(8); i > 0; i--) {
      const extended = (index.readUInt16BE(offset + 60) & 0x4000) !== 0
      const start = offset + (extended ? 64 : 62)
      const end = index.indexOf(0, start)
      if (end === -1) return null
      paths.push(index.toString('utf8', start, end))
      offset += (end - offset + 8) & ~7
    }
    return paths
  }
  catch {
    return null
  }
}

let anchorPrefix: Promise<string> | undefined

// GNU tar matches ./vendor only at the root; bsdtar (macOS) also drops web/js/vendor unless the pattern starts with ^.
function rootAnchor(): Promise<string> {
  anchorPrefix ??= execa('tar', ['--version']).then(r => r.stdout.includes('bsdtar') ? '^./' : './')
  return anchorPrefix
}

// Plain tar, never git: the sandbox can write .git, and host-side git would run its hooks and config.
// The whole tree keeps unpushed commits and uncommitted work; a branch-tip clone would lose them.
async function snapshotCheckout(sessionId: number): Promise<void> {
  const dir = sessionCheckoutDir(sessionId)
  if (!existsSync(join(dir, '.git'))) return
  const archiveDir = sessionArchiveDir(sessionId)
  mkdirSync(archiveDir, { recursive: true })
  // .knecht is separate so a retried restore keeps the live agent state.
  const anchor = await rootAnchor()
  const excludes = ['.knecht', ...regenerableIgnoredDirs(dir)].map(name => `--exclude=${anchor}${name}`)
  const partial = partialArchive(archiveDir, 'checkout.tar.gz')
  await execa('tar', ['-czf', partial, ...excludes, '-C', dir, '.'])
  replaceFile(partial, join(archiveDir, 'checkout.tar.gz'))
  if (existsSync(join(dir, '.knecht'))) {
    const statePartial = partialArchive(archiveDir, 'knecht-state.tar.gz')
    await execa('tar', ['-czf', statePartial, '-C', dir, '.knecht'])
    replaceFile(statePartial, join(archiveDir, 'knecht-state.tar.gz'))
  }
}

async function snapshotDb(sessionId: number): Promise<void> {
  try {
    mkdirSync(sessionArchiveDir(sessionId), { recursive: true })
    await archiveDbVolume(sessionId, sessionArchiveDir(sessionId))
  }
  catch {
    // Restore falls back to the project's base.
  }
}

// When reapExpiredArchives deletes this session's archive, or null if it never will.
export function archiveExpiresAt(sessionId: number): Date | null {
  const { archiveRetentionDays } = getSettings()
  const session = getSessionRow(sessionId)
  if (archiveRetentionDays <= 0 || session?.envState !== 'archived' || !session.previewLastSeen) return null
  return new Date(session.previewLastSeen.getTime() + archiveRetentionDays * 86_400_000)
}

export async function reapExpiredArchives(): Promise<void> {
  const { archiveRetentionDays } = getSettings()
  if (archiveRetentionDays <= 0) return
  const cutoff = new Date(Date.now() - archiveRetentionDays * 86_400_000)
  const expired = listSessionsInEnvState('archived', { seenBefore: cutoff })
  for (const { id } of expired) {
    try {
      await inMailbox(id, 'expiring', async () => {
        if (!stillIn(id, 'archived') || sessionHasActiveWork(id)) return
        // A failed restore can leave an unpacked checkout behind.
        await teardownSession(id)
        await removeTree(sessionArchiveDir(id))
        envEvent(id, 'expire')
      })
    }
    catch {
      // Retried on the next tick.
    }
  }
}

async function dbSource(sessionId: number, project: Project, log: (text: string) => void, signal: AbortSignal | undefined): Promise<Pick<BootPlan, 'dbBase' | 'dbArchive'>> {
  const archiveDir = sessionArchiveDir(sessionId)
  const dbArchive = archivedDbVolume(archiveDir)
  if (dbArchive) return { dbArchive }
  if (existsSync(join(archiveDir, 'db.sql.gz'))) {
    log(`Archived db.sql.gz is no longer restored, starting from ${project.dbDumpPath ? 'the project\'s database' : 'an empty database'}\n`)
  }
  return { dbBase: project.dbDumpPath ? await sessionDbBase(project.id, sessionCheckoutDir(sessionId), log, signal) : null }
}

// After the session's row is deleted: what is still queued is refused, and the operation under way
// is aborted and winds down first, so it cannot bring back what the teardown removed.
export async function deleteEnv(sessionId: number): Promise<void> {
  abortOperation(sessionId)
  await mailboxDrained(sessionId)
  try {
    await teardownSession(sessionId)
  }
  finally {
    await removeTree(sessionArchiveDir(sessionId))
  }
}

export async function teardownSession(sessionId: number): Promise<void> {
  await closeSessionOpencodeServer(sessionId).catch(() => {})
  await removeEnvStack(sessionId)
  await removeWorkspace(sessionId)
  await removeSandboxTree(sessionCheckoutDir(sessionId))
}
