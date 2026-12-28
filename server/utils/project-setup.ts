import { createError } from 'h3'
import type { NewProject, Project, Session } from '#server/db/schema'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { envTransition } from '#server/daemon/envs'
import { cancelFollowupWork } from '#server/daemon/followups'
import { agentSettings, repoHasConfig } from '#server/daemon/setup-boot'
import { runOnCheckout } from '#server/daemon/workspace'
import { repoConfigText } from '#server/utils/repo-config'
import { emptyInputs } from '#server/utils/inputs'
import { checkoutReader, detectEnv } from '#server/utils/env-detect'
import { queueSessionRun } from '#server/utils/session-runs'
import { resolveSession } from '#server/utils/sessions'
import { sessionCheckoutDir } from '#server/utils/storage'
import { listAgentItems } from '#server/stores/agent-items'
import { dropEnvRequests, openEnvRequests } from '#server/stores/env-requests'
import { createFollowup, listSessionFollowupViews } from '#server/stores/followups'
import { updateProjectConfig } from '#server/stores/projects'
import { firstSessionRun, listSessionRunIds, readRunLog } from '#server/stores/runs'
import { listRunSteps } from '#server/stores/run-steps'
import { listSessionObjectRows } from '#server/stores/session-objects'
import { getSessionRow, sessionBase, sessionHasActiveWork } from '#server/stores/sessions'
import { REPO_CONFIG_FILE, resolveEnv, type EnvOverrides, type RepoConfig } from '#shared/utils/env-spec'
import { isActiveStatus } from '#shared/utils/run'
import type { ProjectSetup, SettingChange, SetupAttempt } from '#shared/utils/setup'

function setupSession(project: Project): Session | undefined {
  const id = project.setup?.sessionId
  return id == null ? undefined : getSessionRow(id)
}

// Without a checkout there is nothing to boot again, and on another branch it would test the wrong code.
// An archived one would come back with the settings the user has edited since.
function reusableSession(project: Project): Session | undefined {
  const session = setupSession(project)
  if (!session || sessionBase(session, project) !== project.defaultBranch) return undefined
  return hasCheckout(session) || isActiveStatus(firstSessionRun(session.id)?.status) ? session : undefined
}

// The user's values come last: they were edited on top of what the agent had found.
export async function testSetup(project: Project, config: Partial<NewProject>, requestedBy: string): Promise<void> {
  const reusable = reusableSession(project)
  const previous = setupSession(project)
  if (previous) {
    cancelFollowupWork({ sessionId: previous.id })
    // The user went on without them: what is still missing, the next boot shows again.
    dropEnvRequests(previous.id, () => true)
  }
  const found = reusable && hasCheckout(reusable) ? await agentSettings(reusable.id) : project.setup?.found
  if (reusable) await writeAgentSettings(reusable, {})
  const session = reusable ?? resolveSession(project, null, null)
  const updated = updateProjectConfig(project.id, { ...found, ...config, setup: { sessionId: session.id } })!
  const run = firstSessionRun(session.id) ?? queueSessionRun(updated, session, false, { name: 'Project setup', steps: [], inputs: emptyInputs('manual') })
  createFollowup({ sessionId: session.id, runId: run.id, prompt: '', requestedBy, origin: 'agent', previewAction: 'start' })
  dispatchRuns()
}

// Without a checkout, Docker would create its folder as root, and the clone or restore would fail on it.
const hasCheckout = (session: Session) => session.envState === 'up' || session.envState === 'stopped'

async function writeAgentSettings(session: Session, settings: RepoConfig): Promise<void> {
  if (!hasCheckout(session) || await repoHasConfig(session.id)) return
  await runOnCheckout(session.id, ['rm', '-f', REPO_CONFIG_FILE])
  if (Object.keys(settings).length) await runOnCheckout(session.id, ['tee', REPO_CONFIG_FILE], repoConfigText(settings))
}

// What the agent set for these would win over the user's edit once the setup is saved.
export async function dropAgentSettings(project: Project, edited: Partial<NewProject>): Promise<void> {
  const session = setupSession(project)
  if (!session) return
  const found = Object.entries(project.setup?.found ?? {})
  const kept = found.filter(([key]) => !(key in edited))
  if (kept.length === found.length) return
  const settings: RepoConfig = Object.fromEntries(kept)
  await writeAgentSettings(session, settings)
  updateProjectConfig(project.id, { setup: { sessionId: session.id, found: settings } })
}

export async function saveSetup(project: Project): Promise<void> {
  const session = setupSession(project)
  if (!session || (await projectSetup(project))?.status !== 'up') {
    throw createError({ statusCode: 409, statusMessage: 'The last boot has to be up before the setup can be saved.' })
  }
  await writeAgentSettings(session, {})
  updateProjectConfig(project.id, { ...project.setup?.found, setup: null })
}

export async function projectSetup(project: Project): Promise<ProjectSetup | null> {
  const session = setupSession(project)
  const run = session && firstSessionRun(session.id)
  if (!session || !run) return null
  const steps = listSessionRunIds(session.id).flatMap(runId => listRunSteps(runId).map(step => ({ ...step, runId })))
  const turns = listSessionFollowupViews(session.id).filter(f => f.origin === 'agent')
  const items = listAgentItems(turns.map(t => t.id)).filter(i => i.type === 'message' && !i.subagentId && i.text.trim())
  const attempts = turns.map((turn): SetupAttempt => {
    const boot = steps.findLast(s => s.origin === 'followup' && s.stepId.endsWith(`-${turn.id}`))
    return {
      id: turn.id,
      status: turn.status,
      boot: boot ? { status: boot.status, error: boot.error, logStart: boot.logStart, startedAt: boot.startedAt, finishedAt: boot.finishedAt } : null,
      message: isActiveStatus(turn.status) ? null : items.findLast(i => i.followupId === turn.id)?.text ?? null,
      error: turn.error,
    }
  })
  const pullRequest = listSessionObjectRows(session.id).findLast(o => o.kind === 'pull_request' && o.url)
  const lastBoot = attempts.findLast(a => a.boot)?.boot
  return {
    sessionId: session.id,
    runId: steps.findLast(s => s.origin === 'followup')?.runId ?? run.id,
    status: sessionHasActiveWork(session.id) ? 'working' : lastBoot?.status === 'success' ? 'up' : 'failed',
    error: run.status === 'failed' ? readRunLog(run.id, 0).text.split('✗ ').at(-1)!.trim() : null,
    attempts,
    envRequests: openEnvRequests(session.id),
    preview: {
      hosts: session.previewHosts,
      // Also after a failed boot: a page that answers shows the user what is wrong with it.
      online: !!lastBoot && lastBoot.status !== 'running' && session.tier === 'preview' && session.envState === 'up',
      busy: envTransition(session.id),
    },
    changes: settingChanges(project, session.id),
    pullRequest: pullRequest ? { url: pullRequest.url!, title: pullRequest.title } : null,
  }
}

function settingChanges(project: Project, sessionId: number): SettingChange[] {
  const found = project.setup?.found ?? {}
  const before = resolveEnv({ ...detectEnv(checkoutReader(sessionCheckoutDir(sessionId))), repoConfig: {} }, project)
  const current: EnvOverrides = {
    phpVersion: before.phpVersion.value as EnvOverrides['phpVersion'],
    nodeVersion: before.nodeVersion.value,
    packageManager: before.packageManager.value.name,
    database: before.database.value,
    devServer: before.devServer.value,
    previewPort: before.previewPort.value,
    sharedFolders: before.sharedFolders.value,
    bootCommands: before.bootCommands.value,
    urlMode: before.urlMode.value,
  }
  return (Object.keys(found) as (keyof EnvOverrides)[])
    .map(key => ({ key, from: current[key], to: found[key] }) as SettingChange)
    .filter(({ from, to }) => JSON.stringify(from) !== JSON.stringify(to))
}
