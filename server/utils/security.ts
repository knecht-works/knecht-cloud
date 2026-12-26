import { setImmediate } from 'node:timers/promises'
import { ACTION_KINDS, affects, createPlanner, loadNotices, match, PRESENCE_FILES, PROJECT_FILES, watchNotices, type Ecosystem, type Notice, type ProjectAction, type ProjectFiles, type ProjectPlan } from '@knecht-works/bote'
import { gitProvider } from '#server/git'
import type { Project, Trigger } from '#server/db/schema'
import { liveTopics } from '#shared/utils/live-topics'
import { ACTION_LABELS, securityChecks, type ProjectSecurity, type SecurityChecks, type SecurityPlanView } from '#shared/utils/security'
import { getSettings } from '#server/utils/settings'
import { refreshFramework, withKnownStack } from '#server/utils/framework'
import { emitTopics } from '#server/utils/live'
import { emptyInputs, type TriggerInputs } from '#server/utils/inputs'
import { getProject, listProjects } from '#server/stores/projects'
import { getSecurityPlan, listSecurityPlans, saveSecurityPlan } from '#server/stores/security-plans'
import { listActiveTriggers } from '#server/stores/triggers'
import { getWorkflowRow, getWorkflowRowByName, isWorkflowLive } from '#server/stores/workflows'

// New releases can free a held back fix, so a plan is made again once a day even without a push or a notice.
export const PLAN_STALE_MS = 24 * 60 * 60 * 1000

const PLANNER_IDLE_MS = 60_000
let planner: ReturnType<typeof createPlanner> | null = null
let plannerIdleTimer: ReturnType<typeof setTimeout> | undefined
let feed: ReturnType<typeof watchNotices> | null = null

function acquirePlanner(): ReturnType<typeof createPlanner> {
  if (plannerIdleTimer) {
    clearTimeout(plannerIdleTimer)
    plannerIdleTimer = undefined
  }
  return planner ??= createPlanner()
}

function schedulePlannerClose(): void {
  if (!planner || planning.size > 0 || queued.size > 0 || plannerIdleTimer) return
  // Dropping the worker frees its isolate, cloned advisory corpus and version cache between planning bursts.
  plannerIdleTimer = setTimeout(() => {
    plannerIdleTimer = undefined
    if (planning.size > 0 || queued.size > 0) return
    planner?.close()
    planner = null
  }, PLANNER_IDLE_MS)
  plannerIdleTimer.unref()
}

// Without the stream (tests) every plan loads the notices itself.
export function watchSecurityNotices(onNotice: (notice: Notice) => void): () => void {
  const since = listSecurityPlans().reduce((min, row) => Math.min(min, row.plan.seq), Number.POSITIVE_INFINITY)
  feed = watchNotices({
    ...(Number.isFinite(since) ? { since } : {}),
    onNotice,
    onError: error => console.warn(`[security] ${error.message}`),
  })
  return () => {
    feed?.close()
    feed = null
  }
}

const planning = new Map<number, Promise<ProjectPlan>>()
const queued = new Map<number, { project: Project, force: boolean, promise: Promise<ProjectPlan> }>()

export function projectChecks(project: Project): SecurityChecks {
  return securityChecks(project, getSettings())
}

async function makePlan(requested: Project, force: boolean): Promise<ProjectPlan> {
  const project = await withKnownStack(requested)
  const git = gitProvider(project)
  const checks = projectChecks(project)
  const ecosystems: Ecosystem[] = [...(checks.composer ? ['Packagist' as const] : []), ...(checks.npm ? ['npm' as const] : [])]
  const rootShas = await git.fileShas(project, '', project.defaultBranch)
  const npmShas = checks.npmDir ? await git.fileShas(project, checks.npmDir, project.defaultBranch) : rootShas
  const sources = PROJECT_FILES.map((name) => {
    const npm = !name.startsWith('composer.')
    return { name, path: npm && checks.npmDir ? `${checks.npmDir}/${name}` : name, sha: (npm ? npmShas : rootShas)[name] }
  })
  const binaryLockfiles = PRESENCE_FILES.filter(name => npmShas[name])
  const key = [`${project.repoProvider}:${project.repoId}`, project.defaultBranch, ecosystems.join('+'), ...sources.map(f => `${f.path}@${f.sha ?? ''}`), ...binaryLockfiles].join(' ')
  const stored = getSecurityPlan(project.id)
  if (!force && stored?.key === key) return stored.plan
  // A lockfile merged outside Knecht is the only sign the framework version moved.
  if (stored?.key !== key) refreshFramework(project).catch(() => {})

  const present = sources.filter(f => f.sha)
  const files: ProjectFiles = {
    ...Object.fromEntries(await Promise.all(present.map(async f => [f.name, await git.readFile(project, f.path, project.defaultBranch)] as const))),
    ...Object.fromEntries(binaryLockfiles.map(name => [name, true])),
  }
  const notices = await (feed?.notices() ?? loadNotices())
  const plan = await acquirePlanner().plan(files, { notices, ecosystems })
  // Reported before the plan is stored: if that fails the old plan stays, and the next plan reports them again.
  const newIds = stored ? newIssueIds(stored.plan, plan, notices) : []
  if (newIds.length) onNewIssues(project, plan, newIds)
  saveSecurityPlan(project.id, key, plan, new Date())
  emitTopics(liveTopics.projects)
  return plan
}

type NewIssuesListener = (project: Project, plan: ProjectPlan, noticeIds: string[]) => void
let onNewIssues: NewIssuesListener = () => {}

export function onNewSecurityIssues(listener: NewIssuesListener): void {
  onNewIssues = listener
}

// New is an issue the previous plan did not list although its notice affects what was installed then: the notice
// changed, not the lockfile or the checks. Read from the stored plan, so no plan can miss it, whatever asked for it.
function newIssueIds(previous: ProjectPlan, plan: ProjectPlan, notices: Notice[]): string[] {
  const listed = new Set(previous.issues.map(i => i.id))
  const added = new Set(plan.issues.filter(i => !listed.has(i.id)).map(i => i.id))
  if (!added.size) return []
  return notices.filter(n => added.has(n.id) && affects(previous, n)).map(n => n.id)
}

const FAIL_BACKOFF_MS = 5 * 60 * 1000
const failed = new Map<number, { message: string, at: number }>()

// One plan per project at a time; a later request queues one follow-up pass with the latest project state.
export function planSecurity(project: Project, { force = false } = {}): Promise<ProjectPlan> {
  const running = planning.get(project.id)
  if (running) {
    const existing = queued.get(project.id)
    if (existing) {
      existing.project = project
      existing.force ||= force
      return existing.promise
    }
    const entry: { project: Project, force: boolean, promise: Promise<ProjectPlan> } = {
      project,
      force,
      promise: running.catch(() => null).then(() => {
        queued.delete(project.id)
        return planSecurity(entry.project, { force: entry.force })
      }),
    }
    queued.set(project.id, entry)
    return entry.promise
  }
  const next = makePlan(project, force)
    .then(
      (plan) => {
        failed.delete(project.id)
        return plan
      },
      (error: Error) => {
        failed.set(project.id, { message: error.message, at: Date.now() })
        throw error
      },
    )
    .finally(() => {
      planning.delete(project.id)
      if (!queued.has(project.id)) emitTopics(liveTopics.project(project.id))
      schedulePlannerClose()
    })
  planning.set(project.id, next)
  emitTopics(liveTopics.project(project.id))
  return next
}

function planInBackground(project: Project, force = false): Promise<ProjectPlan | null> {
  return planSecurity(project, { force }).catch((error: Error) => {
    console.warn(`[security] planning ${project.fullName} failed: ${error.message}`)
    return null
  })
}

function coolingDown(projectId: number): boolean {
  const lastFailure = failed.get(projectId)
  return !!lastFailure && Date.now() - lastFailure.at < FAIL_BACKOFF_MS
}

function planIfMissing(project: Project, hasPlan: boolean): void {
  if (!hasPlan && !planning.has(project.id) && !queued.has(project.id) && !coolingDown(project.id)) void planInBackground(project)
}

export function ensureSecurityPlans(projects: Project[], planned?: { has(id: number): boolean }): void {
  for (const project of projects) {
    planIfMissing(project, planned ? planned.has(project.id) : !!getSecurityPlan(project.id))
  }
}

export function projectSecurity(project: Project): ProjectSecurity {
  const stored = getSecurityPlan(project.id)
  const lastFailure = failed.get(project.id)
  planIfMissing(project, !!stored)
  const { installed: _installed, ignoreIds: _ignoreIds, ...plan } = stored?.plan ?? {}
  const checks = projectChecks(project)
  return {
    plan: stored ? plan as SecurityPlanView : null,
    checks,
    plannedAt: stored ? Math.floor(stored.plannedAt.getTime() / 1000) : null,
    planning: planning.has(project.id) || queued.has(project.id),
    error: lastFailure?.message ?? null,
    automation: securityAutomation(project),
    sharedWorkflow: sharedSecurityWorkflow(),
  }
}

export function securityTriggerOf(project: Project, workflowId?: number): Trigger | null {
  const triggers = listActiveTriggers('security').filter(t => t.projectIds.includes(project.id) && (workflowId === undefined || t.workflowId === workflowId))
  return triggers.find(t => isWorkflowLive(getWorkflowRow(t.workflowId))) ?? triggers[0] ?? null
}

function securityAutomation(project: Project): ProjectSecurity['automation'] {
  const trigger = securityTriggerOf(project)
  const workflow = trigger && getWorkflowRow(trigger.workflowId)
  return workflow ? { workflowId: workflow.id, workflowName: workflow.name, paused: !isWorkflowLive(workflow) } : null
}

export const SECURITY_WORKFLOW_NAME = 'Security updates'

// The workflow of the oldest security trigger, so projects join one automation; else one Knecht set up earlier.
function sharedSecurityWorkflow(): ProjectSecurity['sharedWorkflow'] {
  const trigger = listActiveTriggers('security').sort((a, b) => a.id - b.id)[0]
  const workflow = (trigger && getWorkflowRow(trigger.workflowId)) || getWorkflowRowByName(SECURITY_WORKFLOW_NAME)
  return workflow ? { workflowId: workflow.id, workflowName: workflow.name } : null
}

export function onDefaultBranchPush(project: Project): void {
  void planInBackground(project)
}

// Without a project the global checks changed. A plan whose files and ecosystems stay the same is kept.
export function onSecurityChecksChanged(project?: Project): void {
  const projects = project ? [project] : listSecurityPlans().flatMap(row => getProject(row.projectId) ?? [])
  for (const p of projects) void planInBackground(p)
}

export function replanStale(): void {
  const plans = new Map(listSecurityPlans().map(row => [row.projectId, row]))
  for (const project of listProjects()) {
    const row = plans.get(project.id)
    if (!row) planIfMissing(project, false)
    else if (Date.now() - row.plannedAt.getTime() > PLAN_STALE_MS || failed.has(project.id)) void planInBackground(project, true)
  }
}

// A backlog brings thousands of notices at once. A batch lost in a restart comes again: the stream starts at the
// oldest seq of the stored plans.
const NOTICE_BATCH_MS = 100
let noticeBatch: Notice[] = []

// A notice only asks for a new plan; the plan reports what is new (see newIssueIds).
export function onSecurityNotice(notice: Notice): void {
  if (noticeBatch.push(notice) > 1) return
  setTimeout(() => {
    const batch = noticeBatch
    noticeBatch = []
    replanAffected(batch).catch((error: Error) => console.warn(`[security] checking ${batch.length} notices failed: ${error.message}`))
  }, NOTICE_BATCH_MS)
}

async function replanAffected(notices: Notice[]): Promise<void> {
  const ids = new Set(notices.map(n => n.id))
  // Matched apart: an advisory hides the release signal it covers, even when the project ignores that advisory.
  const kinds = [notices.filter(n => n.kind === 'advisory'), notices.filter(n => n.kind === 'release_signal')]
  for (const { id } of listProjects()) {
    await setImmediate()
    const plan = getSecurityPlan(id)?.plan
    if (!plan) continue
    const packages = plan.installed.map(p => ({ ...p, dev: false }))
    // A known notice that changed can bring a fixed release, so it plans again too.
    const affected = plan.issues.some(i => ids.has(i.id))
      || kinds.some(kind => match(packages, kind, { ignoreIds: plan.ignoreIds }).findings.some(f => f.status !== 'ignored'))
    const project = affected && getProject(id)
    if (project) void planInBackground(project, true)
  }
}

function httpsUrl(raw: string): string {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' ? url.href : ''
  }
  catch {
    return ''
  }
}

function actionLine(a: ProjectAction): string {
  const move = a.target ? `${a.package} ${a.installed} -> ${a.target}` : `${a.package} ${a.installed}`
  const parts = [move]
  if (a.constraint) parts.push(`the constraint "${a.constraint}" has to allow it first`)
  if (a.brings?.length) parts.push(`brings ${a.brings.map(b => `${b.package} ${b.installed} -> ${b.target}`).join(', ')}`)
  if (a.blockedBy) parts.push(`held back by ${a.blockedBy.package} ${a.blockedBy.version}, which needs ${a.blockedBy.on} ${a.blockedBy.constraint}`)
  return `- ${parts.join('; ')}`
}

// The inputs a run gets for the actions that close `ids`: the same for a trigger and the fix button.
// `fired` narrows identifier, title, url and status to the advisories a trigger fired for; the body keeps every action.
export function securityInputs(plan: ProjectPlan, actions: ProjectAction[], event: string, npmDir = '', fired?: string[]): TriggerInputs {
  const ids = [...new Set(actions.flatMap(a => [...a.closes, ...a.open]))]
  const issues = plan.issues.filter(i => ids.includes(i.id))
  const commands = new Map(plan.lockfiles.map(l => [l.manager, l.command]))
  const packagesOf = (id: string) => [...new Set(actions.filter(a => a.closes.includes(id) || a.open.includes(id)).map(a => a.package))]
  const body = [
    ...ACTION_KINDS.flatMap((kind) => {
      const list = actions.filter(a => a.kind === kind)
      if (!list.length) return []
      if (kind !== 'update' && kind !== 'refresh') return [`${ACTION_LABELS[kind]}:`, ...list.map(actionLine), '']
      return [...new Set(list.map(a => a.manager))].flatMap((manager) => {
        const where = npmDir && manager !== 'composer' ? ` in \`${npmDir}/\`` : ''
        return [`${ACTION_LABELS[kind]} (then \`${commands.get(manager)}\`${where}):`, ...list.filter(a => a.manager === manager).map(actionLine), '']
      })
    }),
    'Issues:',
    // Omit third-party advisory titles: inputs.body goes straight into an auto-started AI step prompt.
    ...issues.map((i) => {
      const pkgs = packagesOf(i.id).join(', ')
      const url = httpsUrl(i.url)
      return `- ${i.id} (${i.severity}${pkgs ? `, ${pkgs}` : ''})${url ? `: ${url}` : ''}`
    }),
  ].join('\n')
  const named = fired ? plan.issues.filter(i => fired.includes(i.id)) : issues
  const first = named[0]
  return {
    ...emptyInputs(event),
    identifier: named.map(i => i.id).join(', '),
    title: named.length === 1 ? first!.title : `${named.length} security issues`,
    body,
    url: named.length === 1 ? httpsUrl(first!.url) : '',
    status: first?.severity ?? '',
    labels: [...new Set(actions.map(a => a.package))],
  }
}

// Every update that closes an issue: the minimum severity decides when to alert, not what a fix leaves behind.
export function fixActions(plan: ProjectPlan): ProjectAction[] {
  return plan.actions.filter(a => (a.kind === 'update' || a.kind === 'refresh') && a.closes.length)
}

export function securityFixInputs(plan: ProjectPlan, checks: SecurityChecks): TriggerInputs | null {
  const actions = fixActions(plan)
  return actions.length ? securityInputs(plan, actions, 'manual', checks.npmDir) : null
}
