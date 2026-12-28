import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Project, Session } from '#server/db/schema'
import { checkoutEnv } from '#server/daemon/ddev'
import { runOnCheckout } from '#server/daemon/workspace'
import { checkoutReader } from '#server/utils/env-detect'
import { readRepoConfig, repoConfigText } from '#server/utils/repo-config'
import { sessionCheckoutDir } from '#server/utils/storage'
import { getProject, setupQuestions, updateProjectSetup } from '#server/stores/projects'
import { firstSessionRun } from '#server/stores/runs'
import { REPO_CONFIG_FILE, STACK_SETTINGS, type EnvOverrides, type RepoConfig, type ResolvedEnv } from '#shared/utils/env-spec'

export function isSetupSession(project: Pick<Project, 'setup'>, sessionId: number): boolean {
  return project.setup?.sessionId === sessionId
}

export async function repoHasConfig(sessionId: number): Promise<boolean> {
  const sha = firstSessionRun(sessionId)?.startSha
  if (!sha || !existsSync(join(sessionCheckoutDir(sessionId), '.git'))) return false
  return !!(await runOnCheckout(sessionId, ['git', 'ls-tree', '--name-only', sha, '--', REPO_CONFIG_FILE])).trim()
}

// The settings the agent wrote for this session. Empty when the file is the repo's own.
export async function agentSettings(sessionId: number): Promise<RepoConfig> {
  if (await repoHasConfig(sessionId)) return {}
  const { repoConfig = {} } = readRepoConfig(checkoutReader(sessionCheckoutDir(sessionId)))
  return Object.fromEntries(Object.entries(repoConfig).filter(([, value]) => value !== undefined))
}

export async function rememberAgentSettings({ id, projectId }: Pick<Session, 'id' | 'projectId'>, { tested = false } = {}): Promise<void> {
  const found = await agentSettings(id)
  const project = getProject(projectId)
  if (project && isSetupSession(project, id)) updateProjectSetup(projectId, { found, ...(tested && { tested: found }) })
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

async function uncommittedChanges(sessionId: number): Promise<string> {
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

const CLOSING = 'End your turn with a note of at most 8 words in plain text on what was wrong or what you did, such as "Database and security key are missing." or "Build uses npm now." No explanation and no next steps: the user sees your questions, the boots and the pull request right next to it.'

// Work a boot command would repeat in every session, or hide from the user. The first match wins.
const MISPLACED: [RegExp, string][] = [
  [/\bimport-db\b|\|\s*(ddev\s+)?(mysql|mariadb|psql)\b|\b(mysql|mariadb|psql)\b[^|;&]*<\s*[^\s<(]/, 'propose the dump with `knecht-ask database --file <path> "<what it holds>"`, and Knecht imports it once for all sessions'],
  [/\bdrush\s+(-\S+\s+)*(site:install|site-install|si)\b|\bcraft\s+(install(\/craft)?(?![\w/:-])|setup\b)|\bwp(-cli\S*)?\s+core\s+(multisite-)?install\b|\btypo3(cms)?\s+(setup|install:setup)(?![\w:-])/, 'install the site once in the running environment, then propose its database with `knecht-ask database "<what it holds>"`'],
  [/\b(mysql|mariadb|psql)\b.*\b(insert\s+into|update\s+\S+\s+set|delete\s+from|create\s+table)\b/i, 'change the database once in the running environment, then propose it with `knecht-ask database "<what it holds>"`'],
  [/(>|\btee\b(\s+-\S+)*)\s*["']?[^\s;|&]*\.env(\.\w+)*\b/, 'ask for each value with `knecht-ask env --suggest <value> <KEY> "<why>"`, also when it is no secret'],
]

const commandLines = (commands = '') => commands.split('\n').map(line => line.trim()).filter(Boolean)

export function configProblem(sessionId: number): string | null {
  const { configError } = readRepoConfig(checkoutReader(sessionCheckoutDir(sessionId)))
  return configError ? `${REPO_CONFIG_FILE}: ${configError}` : null
}

// Why a setup must not boot yet, whoever asked for the boot. Only work on a task of the user is worth keeping:
// what the agent tried out for the setup itself is meant to be gone.
export async function bootProblem(project: Project, sessionId: number, { onTask }: { onTask: boolean }): Promise<string | null> {
  const misplaced = await misplacedCommand(project, sessionId)
  if (misplaced || !onTask) return misplaced
  const changes = await uncommittedChanges(sessionId)
  return changes ? `a boot starts from your last commit and would lose these changes:\n${changes}\nCommit what you need on a work branch and discard the rest first` : null
}

// Found before the boot, so the user never sees one fail over it. What the user wrote themself stays allowed.
async function misplacedCommand(project: Project, sessionId: number): Promise<string | null> {
  const { repoConfig } = readRepoConfig(checkoutReader(sessionCheckoutDir(sessionId)))
  if (await repoHasConfig(sessionId)) return null
  const own = commandLines(project.bootCommands)
  for (const line of commandLines(repoConfig?.bootCommands).filter(line => !own.includes(line))) {
    const instead = MISPLACED.find(([pattern]) => pattern.test(line))?.[1]
    if (instead) return `this does not belong in the boot commands: ${line}\nInstead, ${instead}`
  }
  return null
}

async function committedDumps(sessionId: number): Promise<string[]> {
  const files = await runOnCheckout(sessionId, ['git', 'ls-files', '--', '*.sql', '*.sql.gz', '*.sql.zip'])
  return files.split('\n').filter(Boolean).slice(0, 10)
}

async function databaseRules({ dbDumpPath, dbDumpSessionId }: Project, sessionId: number): Promise<string> {
  if (dbDumpPath && dbDumpSessionId !== sessionId) return '- The database: Knecht loads the one the user saved for the project before the boot commands run. Never replace or empty it.'
  const propose = '`knecht-ask database "<what it holds>"`, for example "New site with the login admin / knecht."'
  if (dbDumpPath) return `- The database: Knecht loads the one the user saved from this session before the boot commands run. If the site needs something else in it, change it in the running environment and propose it again with ${propose}.`
  const dumps = await committedDumps(sessionId)
  return `- An empty database: Knecht keeps one database for the project and gives every new session a copy before the boot commands run. The boot commands never import or install one. Nothing is saved before the user accepts it.
  - The repository holds a dump: propose it with \`knecht-ask database --file <path> "<what it holds>"\`.${dumps.length ? ` These files may be one: ${dumps.join(', ')}.` : ''}
  - It holds none: ask with \`knecht-ask dump --option "Create dump" "<what is missing>"\` and name the login a new site would get, for example "No database dump. A new site gets the login admin / knecht.". Do not install anything before they choose it, not even to try it.
  - They chose "Create dump": install a new site yourself in the running environment with the tool of the application, with the configuration in the repository and only as much content as the start page needs. Open the start page, then propose the database with ${propose}. Every boot takes a fresh database, so do not run \`knecht-preview\` in between: the new site would be gone. If the environment is stopped, fix what kept it from starting and run \`knecht-preview start\` first: it keeps running when only the start page fails. Files the installation wrote that a new checkout needs belong in a commit, without secrets.
  - There is no database container: set stack.database first, such as mariadb:11.8, mysql:8.4 or postgres:17.`
}

function answersText(project: Project, session: Session): string {
  const { answered } = setupQuestions(project, session.id)
  return answered.length ? `The user answered what you asked:\n${answered.map(q => `- You: ${q.text}\n  User: ${q.answer}`).join('\n')}\n\n` : ''
}

type SetupTurn = { failure: string } | { answered: true, refused: string | null, task: string }

function occasion(turn: SetupTurn): string {
  if ('failure' in turn) return `Knecht booted it and it failed: ${turn.failure}`
  const task = turn.task ? `\n\nThe task of the user you were working on, to finish as well: ${turn.task}` : ''
  if (turn.refused) return `The user answered what you asked, but Knecht did not boot yet: ${turn.refused}\nThen run \`knecht-preview start\`.${task}`
  return `You asked the user something, and they answered. Go on from there.${task}`
}

export async function setupMessage(project: Project, session: Session, turn: SetupTurn, inWorkspace: boolean): Promise<string> {
  const inRepo = await repoHasConfig(session.id)
  const settings = repoConfigText(chosenSettings(checkoutEnv(sessionCheckoutDir(session.id), project)))
  const variables = (project.envVars ?? []).map(v => v.key)
  return `You are setting up this project in Knecht. Every new session boots it from a fresh checkout, and that has to work without you. ${occasion(turn)}

${answersText(project, session)}${inWorkspace ? 'The environment is stopped, so this turn runs in a workspace with the checkout and no database or running site.' : 'The environment is running, so you can look into it: `knecht-logs` shows the logs of its containers.'}

Your goal is a preview that runs, now and in every new session. \`knecht-ask\` gets you whatever only the user has or may decide: a value, a dump, a choice between two ways, their consent. When something is missing that you could make up, such as a key, a template or a new installation, offer it there so that they only have to agree, and never use it before they did. Fix the cause where it belongs:
- Boot commands hold only what every fresh checkout needs again: install packages, build, migrate. Knecht refuses the ones that import or install a database or write an env file.
- Boot commands, dev server, port, versions, folders that sessions share: in ${REPO_CONFIG_FILE} in the root of the repository. ${inRepo ? 'The repository has this file already, so treat it like any other file of it.' : 'Do not commit this file. Knecht saves it when the project is up.'} A field you leave out keeps its current value, a list replaces the whole list, and each boot command is one line. Its fields are stack (php, node, packageManager, database), bootCommands, devServer (command, port), persistentFolders and baseUrls (one word, env or database).
- A mistake in the repository itself: fix it and commit only the files you changed for it, on a work branch. Pages, templates or content that are missing are no mistake to fix: ask with \`knecht-ask question --option "Add a simple one" "<what is missing>"\` before you make any up. Do not push yet: Knecht asks you to open the pull request when the project is up.
- A missing or wrong env variable, also one that is no secret, such as a base URL, a host or the login of the database container: ask for it with \`knecht-ask env <KEY> "<why>"\`. Add \`--suggest <value>\` before the key whenever you can make a value: for a key that only has to be random, such as APP_KEY or a security key (create it with the tool of the framework), in place of a placeholder from an example file, or a stand-in that lets the site run without an external service. For the address of the site, suggest \`'$KNECHT_PREVIEW_URL'\`: every session has its own, and Knecht fills it in. The user sees it in the field and saves it or enters their own. The reason says in a few words what the value is for, and what stays off with yours, for example "Encrypts sessions and cookies." Never suggest a value the service would refuse. Write no value into a file or a boot command.
${await databaseRules(project, session.id)}
- A file the repository holds, but that the site reads from somewhere else, such as an example image: commit it in the right place, with \`git add -f\` if git ignores it, instead of copying it in a boot command.
- Files that only the user has, such as uploads that git ignores: go on without them and say what is missing.

Knecht uses these settings now, written as ${REPO_CONFIG_FILE}:
\`\`\`yaml
${settings.trim()}
\`\`\`
${variables.length ? `These env variables are set in the environment, so no file has to carry them: ${variables.join(', ')}.\n` : ''}
When no question is open, run \`knecht-preview start\`. Knecht resets the checkout to your last commit${inRepo ? '' : `, keeps only ${REPO_CONFIG_FILE}`}, takes a fresh database and boots again. Whatever you install, build or change without a commit is gone then: the boot commands have to do it. Do not run it when you changed nothing or when you asked the user for something: Knecht goes on once they answered. Ask for everything that is missing in one turn, and for nothing you can find out in the repository.

${CLOSING}`
}

export function publishFixesMessage(): string {
  return `The project boots from a fresh checkout now and its start page answers. Publish the commits with your fixes: run \`knecht-git open-pr\`, which also pushes to the pull request of this session if there is one. Do not commit anything else and do not boot again.

${CLOSING}`
}
