import { startRun } from '#server/daemon/runner'
import { startFollowup } from '#server/daemon/followups'
import { getSettings } from '#server/utils/settings'
import type { Run } from '#server/db/schema'
import { listRunningRunSessionIds, listRunningTriggerRuns, listQueuedWorkflowRuns } from '#server/stores/runs'
import { listRunningFollowupSessionIds, listQueuedFollowups } from '#server/stores/followups'

// Started but maybe not yet 'running': guards against double-starting across ticks.
const active = new Map<number, number>()
const activeFollowups = new Map<number, number>()

function busySessions(): Set<number> {
  const busy = new Set<number>([...active.values(), ...activeFollowups.values()])
  for (const sessionId of listRunningRunSessionIds()) busy.add(sessionId)
  for (const sessionId of listRunningFollowupSessionIds()) busy.add(sessionId)
  return busy
}

export function hasRunningWork(): boolean {
  return busySessions().size > 0
}

// Each security run opens its own session and env, so one at a time per project; later advisories wait folded into one run.
const SERIAL_TRIGGER = 'security'
const serialKey = (run: Pick<Run, 'projectId' | 'workflowId'>) => `${run.projectId}:${run.workflowId}`

export function dispatchRuns(): void {
  const all = listQueuedWorkflowRuns()
  const queued = all.filter(({ run }) => !active.has(run.id))

  const busy = busySessions()
  const serialBusy = new Set([
    ...listRunningTriggerRuns(SERIAL_TRIGGER),
    ...all.filter(({ run }) => active.has(run.id) && run.trigger === SERIAL_TRIGGER).map(({ run }) => run),
  ].map(serialKey))
  let capacity = Math.max(1, getSettings().maxConcurrentRuns) - active.size - activeFollowups.size
  for (const { run, project } of queued) {
    if (capacity <= 0) break
    if (busy.has(run.sessionId)) continue
    const serial = run.trigger === SERIAL_TRIGGER ? serialKey(run) : null
    if (serial && serialBusy.has(serial)) continue
    if (serial) serialBusy.add(serial)
    busy.add(run.sessionId)
    active.set(run.id, run.sessionId)
    startRun(run.id, project).finally(() => {
      active.delete(run.id)
      dispatchRuns()
    })
    capacity--
  }

  // A mention's boot run must prepare the env before the mention prompt runs.
  for (const { run } of queued) {
    if (!active.has(run.id)) busy.add(run.sessionId)
  }
  const queuedFollowups = listQueuedFollowups().filter(f => !activeFollowups.has(f.id))
  for (const { id, sessionId } of queuedFollowups) {
    if (capacity <= 0) break
    if (busy.has(sessionId)) continue
    busy.add(sessionId)
    activeFollowups.set(id, sessionId)
    startFollowup(id).finally(() => {
      activeFollowups.delete(id)
      dispatchRuns()
    })
    capacity--
  }
}
