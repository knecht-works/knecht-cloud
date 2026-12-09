import type { ProjectPlan } from '@knecht-works/bote'
import type { Project, Session, Trigger, WorkflowRow } from '#server/db/schema'
import type { TriggerConfig } from '#shared/utils/trigger-form'
import { isAlert, PROJECT_MINIMUM } from '#shared/utils/security'
import type { Step } from '#shared/utils/workflow'
import type { TriggerInputs } from '#server/utils/inputs'
import { conditionsPass, listedOnlyKeys, triggerEvent } from '#server/integrations/trigger-config'
import { findQueuedTriggerRun, latestTriggerRunSessionId, updateRun, workflowRanOnProjectVersion } from '#server/stores/runs'
import { listSessionObjectRows } from '#server/stores/session-objects'
import { getSessionRow } from '#server/stores/sessions'
import { listActiveTriggers } from '#server/stores/triggers'
import { createWorkflow, uniqueWorkflowName } from '#server/stores/workflows'
import { fixActions, projectChecks, SECURITY_WORKFLOW_NAME, securityInputs } from '#server/utils/security'
import { setObjectlessSessionStatus } from '#server/utils/sessions'
import { fireTrigger } from '#server/utils/triggers'
import { securityTriggerForm } from '#server/utils/security-trigger-form'

const EXACT = listedOnlyKeys(securityTriggerForm[0]!.filters)

export function fireSecurityTriggers(project: Project, plan: ProjectPlan, noticeIds: string[]): number[] {
  const matched = noticeIds.flatMap((id) => {
    const issue = plan.issues.find(i => i.id === id)
    const actions = plan.actions.filter(a => a.closes.includes(id) || a.open.includes(id))
    return issue && actions.length ? [{ issue, actions }] : []
  })
  if (!matched.length) return []
  const checks = projectChecks(project)
  const runIds = listActiveTriggers('security', null).flatMap((t) => {
    const config = t.config as unknown as TriggerConfig
    if (!t.projectIds.includes(project.id) || !triggerEvent(config, 'published')) return []
    const passing = matched.filter(({ issue, actions }) => {
      const severity = isAlert(issue.severity, checks.minSeverity) ? [issue.severity, PROJECT_MINIMUM] : [issue.severity]
      const fields = { severity, fix: actions.map(a => a.kind), package: actions.map(a => a.package) }
      return conditionsPass(config, fields, EXACT)
    })
    if (!passing.length) return []
    const ids = [...new Set(passing.map(m => m.issue.id))]
    const allActions = [...new Set([...passing.flatMap(m => m.actions), ...fixActions(plan)])]
    const version = [...ids].sort().join(',')
    if (workflowRanOnProjectVersion(t.workflowId, project.id, version)) return []
    const waiting = findQueuedTriggerRun('security', t.workflowId, project.id)
    if (waiting) {
      const folded = [...new Set([...(waiting.objectVersion?.split(',') ?? []), ...ids])].sort()
      updateRun(waiting.id, { inputs: securityInputs(plan, allActions, 'published', checks.npmDir, folded), objectVersion: folded.join(',') })
      return [waiting.id]
    }
    return startSecurityRun(t, project, securityInputs(plan, allActions, 'published', checks.npmDir, ids), version)
  })
  return [...new Set(runIds)]
}

export function runSecurityTrigger(t: Trigger, project: Project, inputs: TriggerInputs): number[] {
  const waiting = findQueuedTriggerRun('security', t.workflowId, project.id)
  return waiting ? [waiting.id] : startSecurityRun(t, project, inputs)
}

function startSecurityRun(t: Trigger, project: Project, inputs: TriggerInputs, version?: string): number[] {
  const session = securitySession(t.workflowId, project.id)
  const fired = fireTrigger(t, { projectIds: [project.id], inputs, ...(version ? { version } : {}), ...(session ? { session } : {}) })
  if (session && fired.length) setObjectlessSessionStatus(session, 'open')
  return fired
}

// Security issues build on each other, so a run continues the last one's branch and pull request until that closed.
function securitySession(workflowId: number, projectId: number): Session | null {
  const id = latestTriggerRunSessionId('security', workflowId, projectId)
  const session = id ? getSessionRow(id) : undefined
  if (!session) return null
  return session.status === 'closed' && listSessionObjectRows(session.id).length ? null : session
}

export const SECURITY_WORKFLOW_STEPS: Step[] = [
  { type: 'ddev-start', id: 'boot', label: 'Boot the site', description: 'Start the site and database for the update and browser check' },
  { type: 'create-branch', id: 'branch', name: 'knecht/security-{{ run.id }}', description: 'Branch off the default branch for this security run' },
  {
    type: 'ai',
    id: 'update',
    label: 'Make the updates',
    description: 'Update affected packages, read changelogs, check the site and commit',
    prompt: 'Close the security issues below with dependency updates. Also close what `npx -y @knecht-works/bote check <dir> --fail-on low --signals all` and `composer audit` or `npm audit` report, but only for the package managers named below; leave the others untouched. Run these checks first; change nothing only when neither they nor the list below leave anything you can close.\n\n- Name the packages in every update command (`composer update <packages>`, `npm update <packages>`); never a bare update, `-W`, `--with-dependencies`, `npm audit fix` or a lockfile edited by hand. Add a package only when the package manager refuses without it.\n- Stay on the installed major unless only the next major has the fix.\n- No advisory ignores, overrides, resolutions, `--force` or platform changes. Leave what cannot be closed open.\n- Before committing, list every package whose locked minor or major version changed (`git diff` of the lockfiles; 0.x minors count), including ones pulled in, and print the changelog of each (vendor/, node_modules/, the GitHub releases, or else the GitHub compare view between the two tags). Revert every bump whose changes you have not printed or whose breaking change you cannot handle.\n- Apply the updates (migrations and project config, e.g. `ddev craft up`; rebuild the assets when npm packages changed), then check the site in the browser, not with curl: the home page, 3 pages linked from it (all of them if it links fewer; a 404 does not count), the control panel login if there is one and a page using each updated plugin, if any. Read the console and the application logs.\n- Run the checks again and commit everything the update changed, including generated config such as Craft\'s config/project or a Drupal config export, so `git status` is clean (`--no-verify` only when a hook fails for an unrelated reason). Do not push.\n- Write `summary` as concise GitHub-flavored Markdown for the pull request body (no top-level heading, no "committed/not pushed"). The branch can already hold earlier security updates of this session, and `summary` replaces the whole body, so cover every update on the branch since `origin/{{ project.defaultBranch }}`, not only yours: a one-line result sentence, a Markdown table of updated packages (`Package | From | To | Notes`), and short `###` sections for Changelogs, Verification (commands run, pages visited, console and log checks) and Still open (every remaining finding for these package managers with the reason it stays open; omit when none). Claim nothing you did not do.\n- Write `changes` as a Markdown list of only the packages your own commits updated (`package from -> to`), for a comment on the pull request.\n\n{{ inputs.body }}',
    output: 'summary: string\nchanges: string\ncommitted: boolean',
  },
  {
    type: 'if',
    id: 'committed',
    label: 'Anything committed?',
    description: 'Only open a pull request when updates were committed',
    conditions: [[{ left: '{{ steps.update.json.committed }}', op: 'eq', right: 'true' }]],
    then: [{
      type: 'create-pr',
      id: 'pr',
      description: 'Push the branch and open a pull request with the update summary',
      title: 'Security updates',
      body: '{{ steps.update.json.summary }}\n\n<details>\n<summary>Planned updates and advisories</summary>\n\n{{ inputs.body }}\n\n</details>',
    }, {
      type: 'if',
      id: 'followup',
      label: 'Pushed to an open pull request?',
      description: 'Tell the reviewers what a later run added',
      conditions: [[{ left: '{{ steps.pr.existing }}', op: 'eq', right: 'true' }]],
      then: [{
        type: 'comment-pr',
        id: 'comment',
        description: 'Comment with the updates this run added',
        body: 'Run [#{{ run.id }}]({{ run.url }}) for {{ inputs.identifier }} pushed these updates and updated the description:\n\n{{ steps.update.json.changes }}',
      }],
      else: [],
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
