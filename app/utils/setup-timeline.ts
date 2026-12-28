import { stripAnsi } from '#shared/utils/ansi'
import { PREVIEW_ACTIONS } from '#shared/utils/followup'
import { isActiveStatus } from '#shared/utils/run'
import type { ProjectSetup, SetupTurn } from '#shared/utils/setup'
import { runDuration } from '~/utils/dashboard'

export interface SetupEvent {
  id: string
  icon: 'working' | 'cancelled' | 'failed' | 'done' | 'agent'
  title?: string
  detail?: string
  // What the agent says, in its own words.
  message?: string
}

export function setupTimeline(setup: ProjectSetup, log: string): SetupEvent[] {
  if (setup.error) return [{ id: 'checkout', icon: 'failed', title: 'The checkout failed', detail: setup.error }]
  // The agent orders the next boot before it ends its turn, and only one thing happens at a time.
  const current = setup.turns.findIndex(turn => isActiveStatus(turn.status))
  const turns = current === -1 ? setup.turns : setup.turns.slice(0, current + 1)
  return turns.flatMap((turn, i) => [...bootEvents(turn, setup, i === 0, log), ...agentEvents(turn)])
}

// The first boot of a setup only starts the containers: the agent runs the boot commands itself.
const CONTAINERS_ONLY = { running: 'Starting the containers', done: 'Started the containers' }

function bootEvents({ id: turnId, action, status, boot }: SetupTurn, setup: ProjectSetup, first: boolean, log: string): SetupEvent[] {
  if (!action) return []
  const id = `${turnId}-boot`
  const { running, done } = action === 'start' ? CONTAINERS_ONLY : PREVIEW_ACTIONS[action]
  if (!boot || boot.status === 'running') {
    if (!isActiveStatus(status)) return []
    if (setup.preview.busy === 'waiting') return [{ id, icon: 'working', title: running, detail: 'Waiting for room on the server' }]
    // Until its boot starts, the log still ends with the turn before, unless this is the first.
    return [{ id, icon: 'working', title: running, detail: (boot || first ? lastCommand(log) : null) ?? 'Starts in a moment' }]
  }
  // Whoever goes back and tests again cancels the start before, which then only looks like an error.
  if (boot.status === 'cancelled') return turnId === setup.turns.at(-1)?.id ? [{ id, icon: 'cancelled', title: `${running} was cancelled` }] : []
  if (boot.status === 'failed') return [{ id, icon: 'failed', title: `${running} failed`, detail: boot.error ?? undefined }]
  return [{ id, icon: 'done', title: done, detail: runDuration(boot.startedAt, boot.finishedAt, 0) }]
}

function agentEvents({ id: turnId, action, status, boot, text, doing, error }: SetupTurn): SetupEvent[] {
  const id = `${turnId}-agent`
  if (isActiveStatus(status)) {
    if (action && (!boot || boot.status === 'running')) return []
    return [{ id, icon: 'working', message: text ? plainText(text) : 'Knecht is working on it.', detail: doing ?? undefined }]
  }
  return [
    ...(text ? [{ id, icon: 'agent' as const, message: plainText(text) }] : []),
    ...(error && error !== 'Cancelled' ? [{ id: `${id}-error`, icon: 'failed' as const, title: 'Knecht could not go on', detail: error }] : []),
  ]
}

// The command that runs says more than its last line of output.
function lastCommand(log: string): string | null {
  const lines = stripAnsi(log).split('\n').map(line => line.trim()).filter(Boolean)
  return lines.findLast(line => line.startsWith('▶'))?.replace(/^▶\s*/, '') ?? lines.at(-1) ?? null
}

function plainText(markdown: string): string {
  return markdown.replaceAll(/[`*]/g, '').replaceAll(/\s+/g, ' ').trim()
}
