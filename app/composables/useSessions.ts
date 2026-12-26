import { computed, shallowRef, watch } from 'vue'
import { useFetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { useKeptFetch } from '~/composables/useKeptFetch'
import { useLiveTopics } from '~/composables/useLiveTopics'
import type { SessionView } from '~/utils/session'

export const sessionsKey = (projectId?: number) => projectId === undefined ? 'sessions' : `sessions:project:${projectId}`

export function useSessions(projectId?: number) {
  const key = sessionsKey(projectId)
  useLiveTopics(key, [liveTopics.runs])
  return useKeptFetch('/api/sessions', { key, query: projectId === undefined ? {} : { projectId }, default: () => [] })
}

export function useSession(id: number) {
  const key = `session:${id}`
  useLiveTopics(key, [liveTopics.session(id)])
  const request = useKeptFetch(`/api/sessions/${id}`, { key })
  // A failed refresh empties the fetch. The view, with the message someone is writing in it, stays on what it had.
  const session = shallowRef(request.data.value)
  watch(request.data, (fresh) => {
    if (fresh) session.value = fresh
  }, { flush: 'sync' })
  const missing = computed(() => request.error.value?.status === 404)
  return { session, missing, ready: request }
}

// Asks the containers, so only when the environment went up or down and not on every change of the session.
export function useSessionServices(session: () => SessionView) {
  const { id } = session()
  return useFetch(`/api/sessions/${id}/services`, {
    key: `session-services:${id}`,
    lazy: true,
    default: () => [],
    watch: [() => `${session().envState}:${session().preview}`],
  })
}
