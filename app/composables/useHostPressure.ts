import { useFetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import type { HostPressure } from '#shared/utils/host-pressure'
import { useLiveTopics } from '~/composables/useLiveTopics'

export function useHostPressure() {
  useLiveTopics('host-pressure', [liveTopics.hostPressure])
  return useFetch<HostPressure>('/api/host-pressure', { key: 'host-pressure', lazy: true })
}
