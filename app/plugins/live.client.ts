import { clearNuxtData, defineNuxtPlugin, onNuxtReady, useNuxtData, useUserSession } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { invalidateAll, invalidate } from '~/composables/useLiveTopics'
import { openEventSource, type ReopeningEventSource } from '~/utils/event-source'
import { watch } from 'vue'

export default defineNuxtPlugin(() => {
  const { loggedIn } = useUserSession()
  const { data: projects } = useNuxtData<{ id: number, ddevEnv: unknown }[]>('projects')
  let source: ReopeningEventSource | undefined
  let opened = false

  // A lookup the server started while rendering the page can end before this page listens.
  function refetchUnknownStacks() {
    const unknown = projects.value?.filter(p => !p.ddevEnv) ?? []
    if (unknown.length) void invalidate(liveTopics.projects, ...unknown.map(p => liveTopics.project(p.id))).catch(() => {})
  }

  function connect() {
    source = openEventSource('/api/live', {
      // Changes missed while the stream was down are refetched.
      open: () => {
        if (opened) void invalidateAll().catch(() => {})
        else onNuxtReady(refetchUnknownStacks)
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
