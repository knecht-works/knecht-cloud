import { startRun } from '#server/daemon/runner'
import { startFollowup } from '#server/daemon/followups'
import { capacityLimits } from '#server/utils/settings'
import { listRunningRunSessionIds, listQueuedWorkflowRuns } from '#server/stores/runs'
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

export function runCounts(): { running: number, queued: number } {
  const queued = listQueuedWorkflowRuns().filter(({ run }) => !active.has(run.id)).length
  return { running: active.size + activeFollowups.size, queued }
}

export function dispatchRuns(): void {
  const queued = listQueuedWorkflowRuns().filter(({ run }) => !active.has(run.id))

  const busy = busySessions()
  let capacity = capacityLimits().maxConcurrentRuns - active.size - activeFollowups.size
  for (const { run, project } of queued) {
    if (capacity <= 0) break
    if (busy.has(run.sessionId)) continue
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
    void runFollowup(id, () => activeFollowups.delete(id))
    capacity--
  }
}

// A message to an idle session with a running env starts even without a free slot, and takes none.
export function startFollowupNow(id: number): void {
  void runFollowup(id)
}

async function runFollowup(id: number, release?: () => void): Promise<void> {
  try {
    await startFollowup(id)
  }
  catch (e) {
    // Its row may still be queued: dispatching again right here would retry it in an endless loop.
    console.error(`[dispatcher] follow-up ${id} failed to start or finish:`, e)
    return
  }
  finally {
    release?.()
  }
  dispatchRuns()
}
