import type { InternalApi } from 'nitropack/types'
import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'
import { useFetch } from '#imports'

export type KnechtNote = InternalApi['/api/knechte/:id/notes']['get'][number]

export function useKnechtNotes(knechtId: number) {
  const key = `knecht-notes:${knechtId}`
  useLiveTopics(key, [liveTopics.knechtNotes])
  return useFetch<KnechtNote[]>(`/api/knechte/${knechtId}/notes`, { key, default: () => [] })
}
