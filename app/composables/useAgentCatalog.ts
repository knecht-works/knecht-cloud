import { useFetch } from '#imports'
import type { AgentCatalog } from '#shared/utils/agent-config'
import { liveTopics } from '#shared/utils/live-topics'
import { useLiveTopics } from '~/composables/useLiveTopics'

export function useAgentCatalog() {
  useLiveTopics('agent-catalog', [liveTopics.knechte])
  return useFetch<AgentCatalog>('/api/agent-catalog', { key: 'agent-catalog', default: () => ({ commands: [], agents: [], skills: [] }) })
}
