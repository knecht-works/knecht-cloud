import { stripAnsi } from '#shared/utils/ansi'
import type { ProjectSetup, SetupAttempt } from '#shared/utils/setup'
import { runDuration } from '~/utils/dashboard'

export interface SetupEvent {
  id: string
  icon: 'working' | 'waiting' | 'failed' | 'done' | 'agent'
  title?: string
  detail?: string
  // What the agent says, in its own words.
  message?: string
  tone?: 'error'
}

export function setupTimeline(setup: ProjectSetup, log: string): SetupEvent[] {
  if (setup.error) return [{ id: 'checkout', icon: 'failed', title: 'Checkout failed', detail: setup.error, tone: 'error' }]
  const last = setup.attempts.at(-1)
  const boots = setup.attempts.filter(a => !a.answered)
  return setup.attempts.flatMap((attempt): SetupEvent[] => {
    const { id, status, boot, answered, error } = attempt
    const running = status === 'queued' || status === 'running'
    if (answered) return [{ id: `${id}-answer`, icon: 'done', title: 'You answered' }, ...agentEvents(attempt, running, 'Knecht goes on with your answer.')]
    const i = boots.indexOf(attempt)
    const name = `Boot ${i + 1}`
    if (!boot || boot.status === 'running') {
      if (!running && error && error !== 'Cancelled') return [{ id: `${id}-boot`, icon: 'failed', title: `${name} failed`, detail: error, tone: 'error' }]
      if (!running) return [{ id: `${id}-boot`, icon: 'waiting', title: `${name} was cancelled` }]
      // Until its boot starts, the log still ends with the boot before, unless this is the first.
      const line = boot || i === 0 ? lastCommand(log) : null
      const waiting = setup.preview.busy === 'waiting' ? 'Waiting for room on the server' : null
      return [{ id: `${id}-boot`, icon: 'working', title: name, detail: waiting ?? line ?? 'Starts in a moment' }]
    }
    if (boot.status === 'cancelled') return [{ id: `${id}-boot`, icon: 'waiting', title: `${name} was cancelled` }]
    const up = boot.status === 'success'
    return [
      up
        ? { id: `${id}-boot`, icon: 'done', title: `${name} is up`, detail: runDuration(boot.startedAt, boot.finishedAt, 0) }
        : { id: `${id}-boot`, icon: 'failed', title: `${name} failed`, detail: boot.error ?? undefined, tone: 'error' },
      ...agentEvents(attempt, running && id === last?.id, up ? 'Knecht opens a pull request with its fix.' : 'Knecht is looking for the cause.'),
    ]
  })
}

function agentEvents({ id, message, error }: SetupAttempt, working: boolean, doing: string): SetupEvent[] {
  return [
    ...(working ? [{ id: `${id}-agent`, icon: 'working' as const, message: doing }] : []),
    ...(message ? [{ id: `${id}-agent`, icon: 'agent' as const, message: plainText(message) }] : []),
    ...(error && error !== 'Cancelled' ? [{ id: `${id}-agent-error`, icon: 'failed' as const, title: 'The repair stopped', detail: error, tone: 'error' as const }] : []),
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
