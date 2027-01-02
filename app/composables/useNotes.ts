import type { InternalApi } from 'nitropack/types'
import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'
import { useFetch } from '#imports'

export type Note = InternalApi['/api/knechte/:id/notes']['get'][number]

// The notes of a Knecht or a project, whose API path is the owner.
export function useNotes(owner: string) {
  const key = `notes:${owner}`
  useLiveTopics(key, [liveTopics.notes])
  return useFetch<Note[]>(`${owner}/notes`, { key, default: () => [] })
}
