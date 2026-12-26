import { recoverFollowups } from '#server/daemon/followups'
import { recoverRuns } from '#server/daemon/runner'
import { clearPendingDiagnoses } from '#server/stores/runs'
import { failInterruptedSteps } from '#server/stores/run-steps'
import { defineNitroPlugin } from 'nitropack/runtime'

const INTERRUPTED = 'Interrupted by a daemon restart'

export default defineNitroPlugin(() => {
  failInterruptedSteps(INTERRUPTED)
  clearPendingDiagnoses()
  recoverRuns(INTERRUPTED)
  recoverFollowups(INTERRUPTED)
})
