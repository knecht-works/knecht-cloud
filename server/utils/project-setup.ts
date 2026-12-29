import type { NewProject, Project, Session } from '#server/db/schema'
import { dispatchRuns } from '#server/daemon/dispatcher'
import { envTransition } from '#server/daemon/envs'
import { cancelFollowupWork } from '#server/daemon/followups'
import { agentSettings, setupAgain } from '#server/daemon/setup'
import { emptyInputs } from '#server/utils/inputs'
import { queueSessionRun } from '#server/utils/session-runs'
import { resolveSession } from '#server/utils/sessions'
import { listAgentItems } from '#server/stores/agent-items'
import { ANSWERED, dropRequests, openRequests } from '#server/stores/agent-requests'
import { createFollowup, listSessionFollowups } from '#server/stores/followups'
import { updateProjectConfig } from '#server/stores/projects'
import { lastTurnBoot } from '#server/stores/run-steps'
import { firstSessionRun, readRunLog } from '#server/stores/runs'
import { listSessionObjectRows } from '#server/stores/session-objects'
import { getSessionRow, sessionBase, sessionHasActiveWork } from '#server/stores/sessions'
import { isActiveStatus } from '#shared/utils/run'
import { looksAtPage, SETUP_RUN_NAME, setupActivity, type ProjectSetup, type SetupTurn } from '#shared/utils/setup'

function setupSession(project: Project): Session | undefined {
  const id = project.setup?.sessionId
  return id == null ? undefined : getSessionRow(id)
}

// Without a checkout there is nothing to go on with, and on another branch it would be the wrong code.
function reusableSession(project: Project): Session | undefined {
  const session = setupSession(project)
  if (!session || sessionBase(session, project) !== project.defaultBranch) return undefined
  const hasCheckout = session.envState === 'up' || session.envState === 'stopped'
  return hasCheckout || isActiveStatus(firstSessionRun(session.id)?.status) ? session : undefined
}

function stopSetup(session: Session): void {
  cancelFollowupWork({ sessionId: session.id })
  dropRequests(session.id, () => true)
}

export function startSetup(project: Project, config: Partial<NewProject>, requestedBy: string): void {
  const previous = setupSession(project)
  if (previous) stopSetup(previous)
  const reusable = reusableSession(project)
  const session = reusable ?? resolveSession(project, null, null)
  const updated = updateProjectConfig(project.id, { ...config, setup: { sessionId: session.id } })!
  const run = firstSessionRun(session.id) ?? queueSessionRun(updated, session, false, { name: SETUP_RUN_NAME, steps: [], inputs: emptyInputs('manual') })
  const again = reusable && listSessionFollowups(session.id).length > 0
  createFollowup({
    sessionId: session.id,
    runId: run.id,
    prompt: again ? setupAgain(updated) : 'Set up this project.',
    requestedBy,
    origin: 'dashboard',
    // A restart would keep the database of before, and the user may have picked another dump.
    previewAction: session.tier !== 'preview' ? 'start' : updated.dbDumpPath ? 'rebuild' : 'restart',
  })
  dispatchRuns()
}

export function saveSetup(project: Project, settings: Partial<NewProject>): Project {
  return updateProjectConfig(project.id, { ...settings, setup: null })!
}

// For a repo without a page there is nothing to finish.
export function skipSetup(project: Project): void {
  const session = setupSession(project)
  if (session) stopSetup(session)
  updateProjectConfig(project.id, { setup: null })
}

export function projectSetup(project: Project): ProjectSetup | null {
  const session = setupSession(project)
  const run = session && firstSessionRun(session.id)
  if (!session || !run) return null
  const followups = listSessionFollowups(session.id)
  const items = listAgentItems(followups.map(f => f.id))
  const messages = items.filter(i => i.type === 'message' && !i.subagentId && i.text.trim())
  const turns = followups.map((turn, i): SetupTurn => {
    const boot = lastTurnBoot(turn.id)
    // It ends by asking for the answers, which are given by now.
    const answered = followups[i + 1]?.prompt.startsWith(ANSWERED)
    return {
      id: turn.id,
      status: turn.status,
      action: turn.previewAction,
      boot: boot ? { status: boot.status, error: boot.error, startedAt: boot.startedAt, finishedAt: boot.finishedAt } : null,
      text: answered ? null : messages.findLast(item => item.followupId === turn.id)?.text.trim() ?? null,
      doing: items.filter(item => item.followupId === turn.id).map(setupActivity).findLast(Boolean) ?? null,
      error: turn.error,
    }
  })
  const requests = openRequests(session.id)
  const settings = project.setup?.settings
  // Containers alone are no page yet: a check boots it like a new session, and before one the agent brings it up itself.
  const lastBoot = turns.findLastIndex(turn => turn.boot)
  const { action, boot } = turns[lastBoot] ?? {}
  const checked = (action === 'check' || action === 'save') && boot?.status === 'success'
  const sinceBoot = new Set(turns.slice(lastBoot).map(turn => turn.id))
  const hasPage = !!settings || checked || items.some(item => sinceBoot.has(item.followupId) && looksAtPage(item))
  const pullRequest = listSessionObjectRows(session.id).findLast(o => o.kind === 'pull_request' && o.url)
  return {
    sessionId: session.id,
    runId: run.id,
    status: settings ? 'done' : sessionHasActiveWork(session.id) ? 'working' : requests.length ? 'waiting' : 'stopped',
    error: run.status === 'failed' ? readRunLog(run.id, 0).text.split('✗ ').at(-1)!.trim() : null,
    turns,
    requests,
    preview: { hosts: session.previewHosts, online: session.tier === 'preview' && session.envState === 'up' && hasPage, busy: envTransition(session.id) },
    settings: settings ?? agentSettings(session.id),
    pullRequest: pullRequest ? { url: pullRequest.url!, title: pullRequest.title } : null,
  }
}
