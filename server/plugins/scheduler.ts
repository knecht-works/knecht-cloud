import { listDueScheduleTriggers, setTriggerNextFire } from '#server/stores/triggers'
import { nextRun } from '#server/utils/cron'
import { scheduleTimezone } from '#server/utils/trigger-sources'
import { fireTrigger } from '#server/utils/triggers'
import { defineNitroPlugin } from 'nitropack/runtime'

export default defineNitroPlugin(() => {
  setInterval(() => {
    const due = listDueScheduleTriggers(new Date())

    for (const t of due) {
      try {
        fireTrigger(t)
      }
      catch (e) {
        console.error(`Trigger ${t.id} failed to fire:`, (e as Error).message)
      }
      const next = t.cron ? nextRun(t.cron, new Date(), scheduleTimezone(t.config)) : null
      setTriggerNextFire(t.id, next)
    }
  }, 30_000)
})
