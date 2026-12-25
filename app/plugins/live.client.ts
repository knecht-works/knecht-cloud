import { clearNuxtData, defineNuxtPlugin, useUserSession } from '#imports'
import { invalidateAll, invalidate } from '~/composables/useLiveTopics'
import { openEventSource, type ReopeningEventSource } from '~/utils/event-source'
import { watch } from 'vue'

export default defineNuxtPlugin(() => {
  const { loggedIn } = useUserSession()
  let source: ReopeningEventSource | undefined
  let opened = false

  function connect() {
    source = openEventSource('/api/live', {
      // Changes missed while the stream was down are refetched.
      open: () => {
        if (opened) void invalidateAll().catch(() => {})
        opened = true
      },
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
      opened = false
    }
  }, { immediate: true })
})
