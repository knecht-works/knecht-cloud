import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'
import { useFetch } from '#imports'

export function useProjectSecurity(id: number) {
  const key = `project-security:${id}`
  useLiveTopics(key, [liveTopics.project(id)])
  return useFetch(`/api/projects/${id}/security`, { key, lazy: true, server: false })
}
