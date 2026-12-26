import type { Followup } from '#server/db/schema'
import { startRun } from '#server/daemon/runner'
import { startFollowup } from '#server/daemon/followups'
import { capacityLimits } from '#server/utils/settings'
import { listRunningWorkflowRunSessionIds, listQueuedWorkflowRuns } from '#server/stores/runs'
import { listRunningFollowupSessionIds, listQueuedFollowups } from '#server/stores/followups'

// By id, with their session: from the start until the attempt is gone. The row says 'queued' for a moment
// after the start, and has already ended while a cancelled attempt winds down.
const active = new Map<number, number>()
const activeFollowups = new Map<number, number>()
const followupSlots = new Set<number>()

function busySessions(): Set<number> {
  const busy = new Set<number>([...active.values(), ...activeFollowups.values()])
  for (const sessionId of listRunningWorkflowRunSessionIds()) busy.add(sessionId)
  for (const sessionId of listRunningFollowupSessionIds()) busy.add(sessionId)
  return busy
}

export function hasRunningWork(): boolean {
  return busySessions().size > 0
}

export function runCounts(): { running: number, queued: number } {
  const queued = listQueuedWorkflowRuns().filter(({ run }) => !active.has(run.id)).length
  return { running: active.size + followupSlots.size, queued }
}

export function dispatchRuns(): void {
  const queued = listQueuedWorkflowRuns().filter(({ run }) => !active.has(run.id))

  const busy = busySessions()
  let capacity = capacityLimits().maxConcurrentRuns - active.size - followupSlots.size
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
  for (const followup of listQueuedFollowups()) {
    if (capacity <= 0) break
    if (busy.has(followup.sessionId)) continue
    busy.add(followup.sessionId)
    followupSlots.add(followup.id)
    void runFollowup(followup)
    capacity--
  }
}

// A message to an idle session with a running env starts even without a free slot, and takes none.
export function startFollowupNow(followup: Pick<Followup, 'id' | 'sessionId'>): void {
  if (busySessions().has(followup.sessionId)) dispatchRuns()
  else void runFollowup(followup)
}

async function runFollowup({ id, sessionId }: Pick<Followup, 'id' | 'sessionId'>): Promise<void> {
  activeFollowups.set(id, sessionId)
  try {
    await startFollowup(id)
  }
  catch (e) {
    // Its row may still be queued: dispatching again right here would retry it in an endless loop.
    console.error(`[dispatcher] follow-up ${id} failed to start or finish:`, e)
    return
  }
  finally {
    activeFollowups.delete(id)
    followupSlots.delete(id)
  }
  dispatchRuns()
}
