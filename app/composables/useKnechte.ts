import type { InternalApi } from 'nitropack/types'
import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'
import { useFetch } from '#imports'

export type Knecht = InternalApi['/api/knechte']['get'][number]

export function useKnechte() {
  useLiveTopics('knechte', [liveTopics.knechte])
  return useFetch('/api/knechte', { key: 'knechte', default: () => [] })
}
