import { useFetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'

export function useCapacityUsage() {
  useLiveTopics('capacity', [liveTopics.runs])
  return useFetch('/api/capacity', { key: 'capacity', lazy: true })
}
