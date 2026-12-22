import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'
import { useKeptFetch } from '~/composables/useKeptFetch'
import { useFetch } from '#imports'

export function useWorkflows() {
  useLiveTopics('workflows', [liveTopics.workflows])
  return useFetch('/api/workflows', { key: 'workflows', default: () => [] })
}

export function useTriggers() {
  useLiveTopics('triggers', [liveTopics.triggers])
  return useKeptFetch('/api/triggers', { key: 'triggers', default: () => [] })
}
