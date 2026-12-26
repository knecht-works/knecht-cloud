import { handBackObject } from '#server/integrations/assignee'
import { clearPendingDiagnoses, failInterruptedRuns } from '#server/stores/runs'
import { failInterruptedSteps } from '#server/stores/run-steps'
import { failInterruptedFollowups } from '#server/stores/followups'
import { defineNitroPlugin } from 'nitropack/runtime'

export default defineNitroPlugin(() => {
  const runs = failInterruptedRuns('\n✗ Interrupted by a daemon restart\n')

  failInterruptedSteps('Interrupted by a daemon restart')

  const turns = failInterruptedFollowups('Interrupted by a daemon restart')

  clearPendingDiagnoses()

  for (const runId of [...runs.map(r => r.id), ...turns.map(f => f.runId)]) void handBackObject(runId)
})
