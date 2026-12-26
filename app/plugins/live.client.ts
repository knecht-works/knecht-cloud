import { clearNuxtData, defineNuxtPlugin, onNuxtReady, useUserSession } from '#imports'
import { invalidateAll, invalidate } from '~/composables/useLiveTopics'
import { openEventSource, type ReopeningEventSource } from '~/utils/event-source'
import { watch } from 'vue'

export default defineNuxtPlugin(() => {
  const { loggedIn } = useUserSession()
  let source: ReopeningEventSource | undefined

  function connect() {
    source = openEventSource('/api/live', {
      // Changes missed while the stream was down are refetched, and those between the server's render and the first connect.
      open: () => onNuxtReady(() => void invalidateAll().catch(() => {})),
      topics: e => void invalidate(...JSON.parse(e.data)).catch(() => {}),
    })
  }

  watch(loggedIn, (yes) => {
    if (yes && !source) connect()
    if (!yes && source) {
      // The next login in this tab can be someone else.
      clearNuxtData()
      source.close()
      source = undefined
    }
  }, { immediate: true })
})
