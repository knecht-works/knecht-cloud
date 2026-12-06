import { ACTION_KINDS, affects, createPlanner, loadNotices, PROJECT_FILES, watchNotices, type Ecosystem, type Notice, type ProjectAction, type ProjectFiles, type ProjectPlan } from '@knecht-works/bote'
import { gitProvider } from '#server/git'
import type { Project, Trigger } from '#server/db/schema'
import { liveTopics } from '#shared/utils/live-topics'
import { ACTION_LABELS, securityChecks, type ProjectSecurity, type SecurityChecks, type SecurityPlanView } from '#shared/utils/security'
import { getSettings } from '#server/utils/settings'
import { emitTopics } from '#server/utils/live'
import { emptyInputs, type TriggerInputs } from '#server/utils/inputs'
import { getProject } from '#server/stores/projects'
import { getSecurityPlan, listSecurityPlans, saveSecurityPlan } from '#server/stores/security-plans'
import { listActiveTriggers } from '#server/stores/triggers'
import { getWorkflowRow, getWorkflowRowByName } from '#server/stores/workflows'

// New releases can free a held back fix, so a plan is made again once a day even without a push or a notice.
export const PLAN_STALE_MS = 24 * 60 * 60 * 1000

const planner = createPlanner()
let feed: ReturnType<typeof watchNotices> | null = null

// Without the stream (tests, KNECHT_SECURITY=off) every plan loads the notices itself.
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

export function projectChecks(project: Project): SecurityChecks {
  return securityChecks(project, getSettings())
}

async function makePlan(project: Project, force: boolean): Promise<ProjectPlan> {
  const git = gitProvider(project)
  const checks = projectChecks(project)
  const ecosystems: Ecosystem[] = [...(checks.composer ? ['Packagist' as const] : []), ...(checks.npm ? ['npm' as const] : [])]
  const rootShas = await git.fileShas(project, '', project.defaultBranch)
  const npmShas = checks.npmDir ? await git.fileShas(project, checks.npmDir, project.defaultBranch) : rootShas
  const sources = PROJECT_FILES.map((name) => {
    const npm = !name.startsWith('composer.')
    return { name, path: npm && checks.npmDir ? `${checks.npmDir}/${name}` : name, sha: (npm ? npmShas : rootShas)[name] }
  })
  const key = [`${project.repoProvider}:${project.repoId}`, project.defaultBranch, ecosystems.join('+'), ...sources.map(f => `${f.path}@${f.sha ?? ''}`)].join(' ')
  const stored = getSecurityPlan(project.id)
  if (!force && stored?.key === key) return stored.plan

  const present = sources.filter(f => f.sha)
  const files: ProjectFiles = Object.fromEntries(await Promise.all(present.map(async f => [f.name, await git.readFile(project, f.path, project.defaultBranch)] as const)))
  const plan = await planner.plan(files, {
    notices: await (feed?.notices() ?? loadNotices()),
    ecosystems,
  })
  saveSecurityPlan(project.id, key, plan, new Date())
  emitTopics(liveTopics.project(project.id), liveTopics.projects)
  return plan
}

// One plan per project at a time; a later request joins the running one.
export function planSecurity(project: Project, { force = false } = {}): Promise<ProjectPlan> {
  const running = planning.get(project.id)
  if (running) return running
  const next = makePlan(project, force).finally(() => planning.delete(project.id))
  planning.set(project.id, next)
  emitTopics(liveTopics.project(project.id))
  return next
}

const failed = new Map<number, string>()

function planInBackground(project: Project, force = false): Promise<ProjectPlan | null> {
  return planSecurity(project, { force }).then(
    (plan) => {
      failed.delete(project.id)
      return plan
    },
    (error: Error) => {
      failed.set(project.id, error.message)
      console.warn(`[security] planning ${project.fullName} failed: ${error.message}`)
      emitTopics(liveTopics.project(project.id))
      return null
    },
  )
}

export function projectSecurity(project: Project): ProjectSecurity {
  const stored = getSecurityPlan(project.id)
  if (!planning.has(project.id) && (!stored || Date.now() - stored.plannedAt.getTime() > PLAN_STALE_MS)) void planInBackground(project)
  const { installed: _installed, ignoreIds: _ignoreIds, ...plan } = stored?.plan ?? {}
  const checks = projectChecks(project)
  return {
    plan: stored ? plan as SecurityPlanView : null,
    checks,
    plannedAt: stored ? Math.floor(stored.plannedAt.getTime() / 1000) : null,
    planning: planning.has(project.id),
    error: failed.get(project.id) ?? null,
    automation: securityAutomation(project),
    sharedWorkflow: sharedSecurityWorkflow(),
  }
}

export function securityTriggerOf(project: Project): Trigger | null {
  return listActiveTriggers('security').find(t => t.projectIds.includes(project.id)) ?? null
}

function securityAutomation(project: Project): ProjectSecurity['automation'] {
  const trigger = securityTriggerOf(project)
  const workflow = trigger && getWorkflowRow(trigger.workflowId)
  return workflow ? { workflowId: workflow.id, workflowName: workflow.name } : null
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
  for (const row of listSecurityPlans()) {
    const project = getProject(row.projectId)
    if (project && Date.now() - row.plannedAt.getTime() > PLAN_STALE_MS) void planInBackground(project, true)
  }
}

// A notice that is new to a plan plans the project again; onNew hears of each project it now affects.
export function onSecurityNotice(notice: Notice, onNew: (project: Project, plan: ProjectPlan) => void): void {
  for (const row of listSecurityPlans()) {
    // A known notice that changed can bring a fixed release, so it plans again too.
    const known = row.plan.issues.some(i => i.id === notice.id)
    if (!known && (notice.withdrawn || !affects(row.plan, notice))) continue
    const project = getProject(row.projectId)
    if (!project) continue
    void planInBackground(project, true).then((plan) => {
      if (plan && !known && plan.issues.some(i => i.id === notice.id)) onNew(project, plan)
    })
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
export function securityInputs(plan: ProjectPlan, actions: ProjectAction[], event: string, npmDir = ''): TriggerInputs {
  const ids = [...new Set(actions.flatMap(a => [...a.closes, ...a.open]))]
  const issues = plan.issues.filter(i => ids.includes(i.id))
  const commands = new Map(plan.lockfiles.map(l => [l.manager, l.command]))
  const body = [
    ...ACTION_KINDS.flatMap((kind) => {
      const list = actions.filter(a => a.kind === kind)
      if (!list.length) return []
      const manager = list[0]!.manager
      const where = npmDir && manager !== 'composer' ? ` in \`${npmDir}/\`` : ''
      const command = kind === 'update' || kind === 'refresh' ? ` (then \`${commands.get(manager)}\`${where})` : ''
      return [`${ACTION_LABELS[kind]}${command}:`, ...list.map(actionLine), '']
    }),
    'Issues:',
    ...issues.map(i => `- ${i.id} (${i.severity}): ${i.title} ${i.url}`),
  ].join('\n')
  const first = issues[0]
  return {
    ...emptyInputs(event),
    identifier: issues.map(i => i.id).join(', '),
    title: issues.length === 1 ? first!.title : `${issues.length} security issues`,
    body,
    url: issues.length === 1 ? first!.url : '',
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
