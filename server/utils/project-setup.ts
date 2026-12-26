import { createError } from 'h3'
import type { NewProject, Project, Session } from '#server/db/schema'
import { checkoutEnv } from '#server/daemon/ddev'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { envTransition } from '#server/daemon/envs'
import { cancelFollowupWork } from '#server/daemon/followups'
import { commitAll, createBranch, currentBranch } from '#server/daemon/git'
import { sessionSandbox } from '#server/daemon/session-sandbox'
import { agentSettings, chosenSettings, repoHasConfig } from '#server/daemon/setup-boot'
import { runOnCheckout } from '#server/daemon/workspace'
import { emptyInputs } from '#server/utils/inputs'
import { openPullRequest } from '#server/utils/open-pull-request'
import { checkoutReader, detectEnv } from '#server/utils/env-detect'
import { repoConfigText } from '#server/utils/repo-config'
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
import { getSessionRow, isBaseBranch, sessionBase, sessionHasActiveWork } from '#server/stores/sessions'
import { REPO_CONFIG_FILE, resolveEnv, type EnvOverrides, type RepoConfig } from '#shared/utils/env-spec'
import { isActiveStatus } from '#shared/utils/run'
import type { ProjectSetup, SettingChange, SetupAttempt, SetupTarget } from '#shared/utils/setup'

function setupSession(project: Project): Session | undefined {
  const id = project.setup?.sessionId
  return id == null ? undefined : getSessionRow(id)
}

// Without a checkout there is nothing to boot again, and on another branch it would test the wrong code.
function reusableSession(project: Project): Session | undefined {
  const session = setupSession(project)
  if (!session || sessionBase(session, project) !== project.defaultBranch) return undefined
  return session.envState !== 'down' || isActiveStatus(firstSessionRun(session.id)?.status) ? session : undefined
}

// The user's values come last: they were edited on top of what the agent had found.
export async function testSetup(project: Project, config: Partial<NewProject>, requestedBy: string): Promise<void> {
  let session = reusableSession(project)
  let found: RepoConfig = {}
  if (session) {
    cancelFollowupWork({ sessionId: session.id })
    // The user went on without them: what is still missing, the next boot shows again.
    dropEnvRequests(session.id, () => true)
    found = await takeAgentSettings(session.id)
  }
  session ??= resolveSession(project, null, null)
  const updated = updateProjectConfig(project.id, { ...found, ...config, setup: { sessionId: session.id } })!
  const run = firstSessionRun(session.id) ?? queueSessionRun(updated, session, false, { name: 'Project setup', steps: [], inputs: emptyInputs('manual') })
  createFollowup({ sessionId: session.id, runId: run.id, prompt: '', requestedBy, origin: 'agent', previewAction: 'start' })
  dispatchRuns()
}

async function takeAgentSettings(sessionId: number): Promise<RepoConfig> {
  const settings = await agentSettings(sessionId)
  if (!await repoHasConfig(sessionId)) await runOnCheckout(sessionId, ['rm', '-f', REPO_CONFIG_FILE])
  return settings
}

// The settings always take the tested values: a pull request with a knecht.yaml counts only once it is merged.
export async function saveSetup(project: Project, target: SetupTarget): Promise<void> {
  const session = setupSession(project)
  if (!session || (await projectSetup(project))?.status !== 'up') {
    throw createError({ statusCode: 409, statusMessage: 'The last boot has to be up before the setup can be saved.' })
  }
  if (target === 'repo' && !await repoHasConfig(session.id)) await openConfigPullRequest(project, session)
  const settings = target === 'repo' ? await agentSettings(session.id) : await takeAgentSettings(session.id)
  updateProjectConfig(project.id, { ...settings, setup: null })
}

// For a repo without a page there is no boot that could pass.
export function skipSetup(project: Project): void {
  if (project.setup?.sessionId != null) cancelFollowupWork({ sessionId: project.setup.sessionId })
  updateProjectConfig(project.id, { setup: null })
}

async function openConfigPullRequest(project: Project, session: Session): Promise<void> {
  const sandbox = sessionSandbox(session.id, () => {})
  await sandbox.ensureUp()
  const text = repoConfigText(chosenSettings(checkoutEnv(sessionCheckoutDir(session.id), project)))
  // In the sandbox: its code could have left a symlink in the file's place.
  await runOnCheckout(session.id, ['rm', '-f', REPO_CONFIG_FILE])
  await runOnCheckout(session.id, ['tee', REPO_CONFIG_FILE], text)
  let branch = await currentBranch(sandbox)
  if (branch === 'HEAD' || isBaseBranch(branch, session, project)) {
    branch = `knecht/setup-${session.id}`
    await createBranch(sandbox, branch)
  }
  await commitAll(sandbox, `chore: add ${REPO_CONFIG_FILE}`, { paths: [REPO_CONFIG_FILE] })
  await openPullRequest(project, session, {
    sandbox,
    branch,
    title: `Add ${REPO_CONFIG_FILE}`,
    body: `The settings Knecht boots this project with. Once this is merged, they take precedence over the project settings in Knecht.\n\n\`\`\`yaml\n${text.trim()}\n\`\`\``,
    runId: firstSessionRun(session.id)?.id,
  })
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
  const booted = attempts.findLast(a => a.boot)?.boot?.status === 'success'
  return {
    sessionId: session.id,
    runId: steps.findLast(s => s.origin === 'followup')?.runId ?? run.id,
    status: sessionHasActiveWork(session.id) ? 'working' : booted ? 'up' : 'failed',
    error: run.status === 'failed' ? readRunLog(run.id, 0).text.split('✗ ').at(-1)!.trim() : null,
    attempts,
    envRequests: openEnvRequests(session.id),
    preview: {
      hosts: session.previewHosts,
      online: booted && session.tier === 'preview' && session.envState === 'up',
      busy: envTransition(session.id),
    },
    changes: await settingChanges(project, session.id),
    pullRequest: pullRequest ? { url: pullRequest.url!, title: pullRequest.title } : null,
    configInRepo: await repoHasConfig(session.id),
  }
}

async function settingChanges(project: Project, sessionId: number): Promise<SettingChange[]> {
  const found = await agentSettings(sessionId)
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
