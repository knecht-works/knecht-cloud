import { replaceDbBaseWithSession } from '#server/daemon/db-base'
import { defineAction } from '#server/workflows/actions/types'

export const replaceDbBaseAction = defineAction({
  type: 'replace-db-base',
  params: {},
  async run(_step, rt) {
    rt.log(`\n▶ replace-db-base\n`)
    await replaceDbBaseWithSession(rt.sessionId, rt.log, rt.signal)
    return undefined
  },
})
