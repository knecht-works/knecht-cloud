import type { ProjectPlan } from '@knecht-works/bote'
import type { Project, WorkflowRow } from '#server/db/schema'
import type { TriggerConfig } from '#shared/utils/trigger-form'
import { isAlert, PROJECT_MINIMUM } from '#shared/utils/security'
import type { Step } from '#shared/utils/workflow'
import { conditionsPass, listedOnlyKeys, triggerEvent } from '#server/integrations/trigger-config'
import { listActiveTriggers } from '#server/stores/triggers'
import { createWorkflow, uniqueWorkflowName } from '#server/stores/workflows'
import { fixActions, projectChecks, SECURITY_WORKFLOW_NAME, securityInputs } from '#server/utils/security'
import { fireTrigger } from '#server/utils/triggers'
import { securityTriggerForm } from '#server/utils/security-trigger-form'

const EXACT = listedOnlyKeys(securityTriggerForm[0]!.filters)

export function fireSecurityTriggers(project: Project, plan: ProjectPlan, noticeId: string): number[] {
  const issue = plan.issues.find(i => i.id === noticeId)
  const actions = plan.actions.filter(a => a.closes.includes(noticeId) || a.open.includes(noticeId))
  if (!issue || !actions.length) return []
  const checks = projectChecks(project)
  const severity = isAlert(issue.severity, checks.minSeverity) ? [issue.severity, PROJECT_MINIMUM] : [issue.severity]
  const fields = { severity, fix: actions.map(a => a.kind), package: actions.map(a => a.package) }
  return listActiveTriggers('security', null)
    .filter((t) => {
      const config = t.config as unknown as TriggerConfig
      return t.projectIds.includes(project.id) && triggerEvent(config, 'published') && conditionsPass(config, fields, EXACT)
    })
    .flatMap(t => fireTrigger(t, { projectIds: [project.id], inputs: securityInputs(plan, [...new Set([...actions, ...fixActions(plan)])], 'published', checks.npmDir), version: noticeId }))
}

export const SECURITY_WORKFLOW_STEPS: Step[] = [
  { type: 'ddev-start', id: 'boot', label: 'Boot the site' },
  { type: 'create-branch', id: 'branch', name: 'knecht/security-{{ run.id }}' },
  {
    type: 'ai',
    id: 'update',
    label: 'Make the updates',
    prompt: 'Close these security issues with dependency updates.\n\n- Update only the packages they need: name them in the update command (`composer update <packages>` without `--with-dependencies`, `npm update <packages>`, `pnpm update <packages>`) and add another package only when the package manager says it must move.\n- Stay on the current major version of every package unless the package that closes an issue requires the next one.\n- Never work around the package manager: no advisory ignores, overrides or forced resolutions. An issue that cannot be closed otherwise stays open; say why.\n- Before you commit, read the changelog of every package that moves to a new minor or major version (in vendor/ or node_modules/, or its releases) and leave out an update whose breaking changes you cannot handle safely. List the changelogs you read. An update whose changelog you did not read stays out.\n- The updates below are a suggestion: if one does not resolve, find one that does.\n\nThen make sure the site runs the updated code (migrations, caches, a dev server restart or a rebuild) and check in the browser, not with curl, that it still works: open the home page, click through at least three pages linked from it, open the control panel login if the site has one, and read the browser console and the application logs for errors. If the site has fewer pages, say which ones you checked.\n\nCommit in the style of the repository; use --no-verify only if a hook fails for a reason unrelated to the change. Do not push or open a pull request.\n\n{{ inputs.body }}',
    output: 'summary: string\ncommitted: boolean',
  },
  {
    type: 'if',
    id: 'committed',
    label: 'Anything committed?',
    conditions: [[{ left: '{{ steps.update.json.committed }}', op: 'eq', right: 'true' }]],
    then: [{
      type: 'create-pr',
      id: 'pr',
      title: 'Security updates',
      body: '{{ steps.update.json.summary }}\n\n{{ inputs.body }}',
    }],
    else: [],
  },
]

export function createSecurityWorkflow(): WorkflowRow {
  return createWorkflow({
    name: uniqueWorkflowName(SECURITY_WORKFLOW_NAME),
    description: 'Make the dependency updates that close known security issues and open a pull request.',
    steps: SECURITY_WORKFLOW_STEPS,
    publishedAt: new Date(),
  })
}
