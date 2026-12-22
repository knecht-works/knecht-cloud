import { getCurrentInstance, onMounted, toValue } from 'vue'
import { createUseFetch, refreshNuxtData, useNuxtApp } from '#imports'

// Client only: kept keys on screen that were not fetched again yet, with their refresh once it runs.
const unconfirmed = new Map<string, Promise<void> | null>()

// A fetch whose data outlives its page. A return shows it at once and refreshes it when the page is
// on screen: live topics only reach mounted keys, so it may have changed unseen.
export const useKeptFetch = createUseFetch(({ key: keyOption }) => {
  const key = toValue(keyOption)
  return {
    // Joins a request under way instead of starting it over, for a page and its parent asking together.
    dedupe: key && useNuxtApp()._asyncDataPromises[key] ? 'defer' : 'cancel',
    getCachedData(key, nuxtApp, { cause }) {
      const data = nuxtApp.payload._errors[key] ? undefined : nuxtApp.payload.data[key]
      if (import.meta.server || nuxtApp.isHydrating) return data
      if (cause !== 'initial' || data === undefined || !getCurrentInstance()) return undefined
      unconfirmed.set(key, null)
      onMounted(() => confirmKept(key))
      return data
    },
  }
})

// For what is decided once from the data, like the start values of a form: resolves when it is fresh.
export function confirmKept(key: string): Promise<void> {
  const running = unconfirmed.get(key)
  if (running !== null) return running ?? Promise.resolve()
  const refresh = refreshNuxtData(key).finally(() => {
    if (unconfirmed.get(key) === refresh) unconfirmed.delete(key)
  })
  unconfirmed.set(key, refresh)
  return refresh
}
