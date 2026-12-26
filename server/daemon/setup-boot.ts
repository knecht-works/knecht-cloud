import type { Project, Session } from '#server/db/schema'
import { checkoutEnv } from '#server/daemon/ddev'
import { commitHasFile } from '#server/daemon/git'
import { runOnCheckout } from '#server/daemon/workspace'
import { checkoutReader } from '#server/utils/env-detect'
import { readRepoConfig, repoConfigText } from '#server/utils/repo-config'
import { sessionCheckoutDir } from '#server/utils/storage'
import { getProject, updateProjectConfig } from '#server/stores/projects'
import { firstSessionRun } from '#server/stores/runs'
import { REPO_CONFIG_FILE, STACK_SETTINGS, type EnvOverrides, type RepoConfig, type ResolvedEnv } from '#shared/utils/env-spec'

export function isSetupSession(project: Pick<Project, 'setup'>, sessionId: number): boolean {
  return project.setup?.sessionId === sessionId
}

export async function repoHasConfig(sessionId: number): Promise<boolean> {
  const sha = firstSessionRun(sessionId)?.startSha
  return !!sha && commitHasFile(sessionCheckoutDir(sessionId), sha, REPO_CONFIG_FILE)
}

// The settings the agent wrote for this session. Empty when the file is the repo's own.
export async function agentSettings(sessionId: number): Promise<RepoConfig> {
  if (await repoHasConfig(sessionId)) return {}
  const { repoConfig = {} } = readRepoConfig(checkoutReader(sessionCheckoutDir(sessionId)))
  return Object.fromEntries(Object.entries(repoConfig).filter(([, value]) => value !== undefined))
}

export async function rememberAgentSettings({ id, projectId }: Pick<Session, 'id' | 'projectId'>): Promise<void> {
  const found = await agentSettings(id)
  const project = getProject(projectId)
  if (project && isSetupSession(project, id)) updateProjectConfig(projectId, { setup: { sessionId: id, found } })
}

// Only what differs from the defaults: a knecht.yaml with every value would pin what Knecht detects on its own.
export function chosenSettings(env: ResolvedEnv): RepoConfig {
  const chosen = <K extends keyof EnvOverrides & keyof ResolvedEnv>(key: K) =>
    (env[key].source === 'setting' || env[key].source === REPO_CONFIG_FILE) && !(env.source === 'ddev' && STACK_SETTINGS.includes(key))
  return {
    ...(chosen('phpVersion') && { phpVersion: env.phpVersion.value }),
    ...(chosen('nodeVersion') && { nodeVersion: env.nodeVersion.value }),
    ...(chosen('packageManager') && { packageManager: env.packageManager.value.name }),
    ...(chosen('database') && env.database.value && { database: env.database.value }),
    ...(env.bootCommands.value.trim() && { bootCommands: env.bootCommands.value }),
    ...(env.devServer.value && env.previewPort.value && { devServer: env.devServer.value, previewPort: env.previewPort.value }),
    ...(env.sharedFolders.value.length && { sharedFolders: env.sharedFolders.value }),
    ...(env.urlMode.value === 'rewrite' && { urlMode: env.urlMode.value }),
  }
}

export async function hasUnpublishedFixes(sessionId: number): Promise<boolean> {
  return !!(await runOnCheckout(sessionId, ['git', 'rev-list', '-n', '1', 'HEAD', '--not', '--remotes'])).trim()
}

export async function uncommittedChanges(sessionId: number): Promise<string> {
  const settings = await repoHasConfig(sessionId) ? [] : [`:!/${REPO_CONFIG_FILE}`]
  return (await runOnCheckout(sessionId, ['git', 'status', '--porcelain', '--', ':/', ...settings])).trim()
}

// Back to what a new session checks out: a boot that needs anything not committed must not pass here.
export async function resetCheckout(sessionId: number, log: (text: string) => void): Promise<void> {
  await runOnCheckout(sessionId, ['git', 'reset', '-q', '--hard'])
  const settings = await repoHasConfig(sessionId) ? [] : ['-e', `/${REPO_CONFIG_FILE}`]
  try {
    await runOnCheckout(sessionId, ['git', 'clean', '-ffdxq', '-e', '/.knecht/', ...settings])
  }
  catch (e) {
    log(`Some files of the last boot could not be removed: ${(e as Error).message}\n`)
  }
}

const CLOSING = 'End your turn with one short sentence in plain text, at most 30 words, that tells the user what was wrong and what you did or what they have to do. The user reads only this sentence.'

export async function setupFailedMessage(project: Project, session: Session, failure: string, inWorkspace: boolean): Promise<string> {
  const inRepo = await repoHasConfig(session.id)
  const settings = repoConfigText(chosenSettings(checkoutEnv(sessionCheckoutDir(session.id), project)))
  return `You are setting up this project in Knecht. Every new session boots it from a fresh checkout, and that has to work without you. Knecht booted it and it failed: ${failure}

${inWorkspace ? 'The environment is stopped, so this turn runs in a workspace with the checkout and no database or running site.' : 'The environment is running, so you can look into it: `knecht-logs` shows the logs of its containers.'}

Find the cause and fix it where it belongs:
- Boot commands, dev server, port, versions, folders that sessions share: in ${REPO_CONFIG_FILE} in the root of the repository. ${inRepo ? 'The repository has this file already, so treat it like any other file of it.' : 'Do not commit this file. Knecht saves it when the project is up.'} A field you leave out keeps its current value, a list replaces the whole list. Its fields are stack (php, node, packageManager, database), bootCommands, devServer (command, port), persistentFolders and baseUrls (env or database).
- A mistake in the repository itself: fix it and commit only the files you changed for it, on a work branch. Do not push yet: Knecht asks you to open the pull request when the project is up.
- A value only the user has, like a license key or an API token: ask for it with \`knecht-env request\`. Never invent one and never write one to a file.

Knecht uses these settings now, written as ${REPO_CONFIG_FILE}:
\`\`\`yaml
${settings.trim()}
\`\`\`

Then run \`knecht-preview start\`. Knecht resets the checkout to your last commit${inRepo ? '' : `, keeps only ${REPO_CONFIG_FILE}`}, takes a fresh database and boots again. Whatever you install, build or change without a commit is gone then: the boot commands have to do it. Do not run \`knecht-preview start\` when you changed nothing or when you wait for the user.

${CLOSING}`
}

export function publishFixesMessage(): string {
  return `The project boots from a fresh checkout now and its start page answers. Publish the commits with your fixes: run \`knecht-git open-pr\`, which also pushes to the pull request of this session if there is one. Do not commit anything else and do not boot again.

${CLOSING}`
}
