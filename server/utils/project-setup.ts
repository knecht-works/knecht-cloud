import { basename, posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createError } from 'h3'
import type { NewProject, Project, Session } from '#server/db/schema'
import { databaseEnv, projectUsesPostgres, replaceDbBaseWithSession } from '#server/daemon/db-base'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { envTransition } from '#server/daemon/envs'
import { cancelFollowupWork } from '#server/daemon/followups'
import { agentSettings, rememberAgentSettings, repoHasConfig } from '#server/daemon/setup-boot'
import { copyCommittedFile, MAX_COMMITTED_FILE_BYTES, runOnCheckout } from '#server/daemon/workspace'
import { dumpRejection } from '#server/utils/dump'
import { importDump } from '#server/utils/dump-import'
import { repoConfigText } from '#server/utils/repo-config'
import { emptyInputs } from '#server/utils/inputs'
import { checkoutReader, detectEnv } from '#server/utils/env-detect'
import { queueSessionRun } from '#server/utils/session-runs'
import { resolveSession } from '#server/utils/sessions'
import { partialArchive, projectDumpDir, removeFile, sessionCheckoutDir } from '#server/utils/storage'
import { listAgentItems } from '#server/stores/agent-items'
import { dropEnvRequests, openEnvRequests } from '#server/stores/env-requests'
import { createFollowup, getFollowup, getRunningFollowup, listSessionFollowupViews, queuedAgentFollowup } from '#server/stores/followups'
import { hasUnheardAnswer, requireProject, setupQuestions, updateProjectConfig, updateProjectSetup } from '#server/stores/projects'
import { firstSessionRun, listSessionRunIds, readRunLog } from '#server/stores/runs'
import { listRunSteps } from '#server/stores/run-steps'
import { listSessionObjectRows } from '#server/stores/session-objects'
import { getSessionRow, requireSession, sessionBase, sessionHasActiveWork } from '#server/stores/sessions'
import { REPO_CONFIG_FILE, resolveEnv, type EnvOverrides, type RepoConfig } from '#shared/utils/env-spec'
import { formatBytes } from '#shared/utils/bytes'
import { isActiveStatus } from '#shared/utils/run'
import type { ProjectSetup, SettingChange, SetupAttempt, SetupQuestion, StoredSetupQuestion } from '#shared/utils/setup'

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
  const updated = updateProjectConfig(project.id, { ...found, ...config, setup: { sessionId: session.id, questions: project.setup?.questions?.filter(q => q.answer !== undefined) } })!
  const run = firstSessionRun(session.id) ?? queueSessionRun(updated, session, false, { name: 'Project setup', steps: [], inputs: emptyInputs('manual') })
  createFollowup({ sessionId: session.id, runId: run.id, prompt: '', requestedBy, origin: 'agent', previewAction: 'start' })
  dispatchRuns()
}

export function askQuestion(project: Project, asked: Omit<SetupQuestion, 'id'>): void {
  const questions = project.setup?.questions ?? []
  const aboutDatabase = (q: Omit<SetupQuestion, 'id'>) => q.dump || !!q.database
  const same = (q: StoredSetupQuestion) => q.answer === undefined && (q.text === asked.text || (aboutDatabase(q) && aboutDatabase(asked)))
  const id = Math.max(0, ...questions.map(q => q.id)) + 1
  const askedIn = getRunningFollowup(project.setup!.sessionId!)?.id ?? null
  updateProjectSetup(project.id, { questions: [...questions.filter(q => !same(q)), { ...asked, id, askedIn }] })
}

function openQuestion(projectId: number, id: number): { sessionId: number, question: StoredSetupQuestion } {
  const { setup } = requireProject(projectId)
  const question = setup?.questions?.find(q => q.id === id && q.answer === undefined)
  if (setup?.sessionId == null || !question) {
    throw createError({ statusCode: 409, statusMessage: 'This question is not open any more. Someone may have answered it already.' })
  }
  return { sessionId: setup.sessionId, question }
}

export function answerQuestion(projectId: number, id: number, answer: string, answeredBy: string): void {
  closeQuestion(projectId, id, { answer }, answeredBy)
}

function closeQuestion(projectId: number, id: number, answered: Pick<StoredSetupQuestion, 'answer' | 'databaseSaved'>, answeredBy: string): void {
  const { sessionId, question } = openQuestion(projectId, id)
  updateProjectSetup(projectId, { questions: requireProject(projectId).setup!.questions!.map(q => q.id === id ? { ...q, ...answered } : q) })
  const project = requireProject(projectId)
  if (setupQuestions(project, sessionId).open.length || openEnvRequests(sessionId).length || queuedAgentFollowup({ sessionId })) return
  const previewAction = hasUnheardAnswer(project, sessionId, question.askedIn ?? null) ? null : 'start'
  const task = question.askedIn == null ? '' : getFollowup(question.askedIn)?.prompt ?? ''
  createFollowup({ sessionId, runId: firstSessionRun(sessionId)!.id, prompt: task, requestedBy: answeredBy, origin: 'agent', previewAction })
  dispatchRuns()
}

// Returns why it cannot be proposed. The user should never accept something Knecht then refuses.
export async function proposeDatabase(session: Session, text: string, file?: string): Promise<string | null> {
  await rememberAgentSettings(session)
  const project = requireProject(session.projectId)
  if (project.dbDumpPath && project.dbDumpSessionId !== session.id) {
    return 'the project has a database already, and every boot loads it before the boot commands'
  }
  if (!databaseEnv(project).hasDb.value) return `this environment has no database container: set stack.database in ${REPO_CONFIG_FILE} first, such as mariadb:11.8, mysql:8.4 or postgres:17`
  if (file === undefined) {
    if (session.tier !== 'preview' || session.envState !== 'up') return 'the environment is not running, so there is no database to save: boot it with knecht-preview start first'
    askQuestion(project, { text, options: [], dump: !project.dbDumpPath, database: { from: 'session' } })
    return null
  }
  const path = posix.normalize(file)
  const inRepo = !posix.isAbsolute(path) && !path.startsWith('..')
  const [entry] = inRepo ? (await runOnCheckout(session.id, ['git', 'ls-tree', '-l', 'HEAD', '--', path])).split('\n') : []
  const size = /^100\d+ blob \S+ +(\d+)\t/.exec(entry ?? '')?.[1]
  if (!size) return `${file} is not a committed file of the repository`
  if (Number(size) > MAX_COMMITTED_FILE_BYTES) return `${file} has ${formatBytes(Number(size))}, and Knecht takes a dump of the repository only up to ${formatBytes(MAX_COMMITTED_FILE_BYTES)}`
  const copy = partialArchive(projectDumpDir(project.id), 'proposed')
  try {
    await copyCommittedFile(session.id, path, copy)
    const rejected = await dumpRejection(copy, projectUsesPostgres(project))
    if (rejected) return `${file} cannot be imported: ${rejected}`
  }
  finally {
    removeFile(copy)
  }
  askQuestion(project, { text, options: [], dump: !project.dbDumpPath, database: { from: 'repo', path, size: Number(size) } })
  return null
}

const DATABASE_SAVED = { answer: 'Saved', databaseSaved: true }

// The copy of a session outlasts a request, so the question stays open until it is done and the project's build state
// says how far it is. A copy that fails or is interrupted leaves it open to try again.
export async function acceptDatabase(projectId: number, id: number, acceptedBy: string): Promise<void> {
  const { sessionId, question: { database } } = openQuestion(projectId, id)
  if (!database) throw createError({ statusCode: 409, statusMessage: 'This question proposes no database.' })
  if (sessionHasActiveWork(sessionId)) throw createError({ statusCode: 409, statusMessage: 'Knecht still works on the setup. Try again once it is done.' })
  if (!hasCheckout(requireSession(sessionId))) throw createError({ statusCode: 409, statusMessage: 'The session of this setup is archived. Go back and test the preview again.' })
  if (database.from === 'repo') {
    const rejected = await importDump(requireProject(projectId), basename(database.path), async (path) => {
      await copyCommittedFile(sessionId, database.path, path)
      return true
    })
    if (rejected) throw createError({ statusCode: 422, statusMessage: rejected })
    return closeQuestion(projectId, id, DATABASE_SAVED, acceptedBy)
  }
  const saved = replaceDbBaseWithSession(sessionId).then(() => closeQuestion(projectId, id, DATABASE_SAVED, acceptedBy))
  // Reported through the build state of the project.
  saved.catch(() => {})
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
  // The settings page sends a whole section, also the fields the user did not touch.
  const changed = (key: string) => key in edited && !isDeepStrictEqual(edited[key as keyof Project], project[key as keyof Project])
  const kept = (settings: RepoConfig = {}): RepoConfig => Object.fromEntries(Object.entries(settings).filter(([key]) => !changed(key)))
  const { found = {}, tested } = project.setup!
  if (![found, tested ?? {}].some(settings => Object.keys(settings).some(changed))) return
  await writeAgentSettings(session, kept(found))
  updateProjectSetup(project.id, { found: kept(found), tested: tested && kept(tested) })
}

export async function saveSetup(project: Project): Promise<void> {
  const session = setupSession(project)
  if (!session || (await projectSetup(project))?.status !== 'up') {
    throw createError({ statusCode: 409, statusMessage: 'The last boot has to be up before the setup can be saved.' })
  }
  await writeAgentSettings(session, {})
  updateProjectConfig(project.id, { ...project.setup?.tested, setup: null })
}

// For a repo without a page there is no boot that could pass.
export async function skipSetup(project: Project): Promise<void> {
  const session = setupSession(project)
  if (session) {
    cancelFollowupWork({ sessionId: session.id })
    dropEnvRequests(session.id, () => true)
    await writeAgentSettings(session, {})
  }
  updateProjectConfig(project.id, { ...project.setup?.tested, setup: null })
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
      answered: turn.previewAction === null,
      message: isActiveStatus(turn.status) ? null : items.findLast(i => i.followupId === turn.id)?.text ?? null,
      error: turn.error,
    }
  })
  const pullRequest = listSessionObjectRows(session.id).findLast(o => o.kind === 'pull_request' && o.url)
  const lastBoot = attempts.findLast(a => a.boot)?.boot
  const status = sessionHasActiveWork(session.id) ? 'working' : lastBoot?.status === 'success' ? 'up' : 'failed'
  return {
    sessionId: session.id,
    runId: steps.findLast(s => s.origin === 'followup')?.runId ?? run.id,
    status,
    error: run.status === 'failed' ? readRunLog(run.id, 0).text.split('✗ ').at(-1)!.trim() : null,
    attempts,
    envRequests: openEnvRequests(session.id),
    questions: setupQuestions(project, session.id).open.map(({ id, text, options, dump, database }) => ({ id, text, options, dump, database: database ?? null })),
    preview: {
      hosts: session.previewHosts,
      // Also after a failed boot: a page that answers shows the user what is wrong with it.
      online: !!lastBoot && lastBoot.status !== 'running' && session.tier === 'preview' && session.envState === 'up',
      busy: envTransition(session.id),
    },
    changes: settingChanges(project, session.id, status === 'up' ? project.setup?.tested : project.setup?.found),
    pullRequest: pullRequest ? { url: pullRequest.url!, title: pullRequest.title } : null,
  }
}

function settingChanges(project: Project, sessionId: number, found: RepoConfig = {}): SettingChange[] {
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
