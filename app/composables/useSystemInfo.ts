import { useFetch, useRoute } from '#imports'

export function useSystemInfo() {
  // It waits for docker, ddev and once an hour for GitHub, so only the render of the page that shows it may wait.
  return useFetch('/api/system', { key: 'system', lazy: true, server: useRoute().path === '/system', dedupe: 'defer' })
}
