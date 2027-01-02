import type { InternalApi } from 'nitropack/types'
import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'
import { useFetch } from '#imports'

export type KnechtUse = InternalApi['/api/knechte/uses']['get'][number][number]

export function useKnechtUses() {
  useLiveTopics('knecht-uses', [liveTopics.knechte, liveTopics.knechtNotes, liveTopics.workflows, liveTopics.projects])
  return useFetch<Record<number, KnechtUse[]>>('/api/knechte/uses', { key: 'knecht-uses', default: () => ({}) })
}
