import { liveTopics } from '#shared/utils/live-topics'
import { computeRunStats, type RunStats } from '#shared/utils/run-stats'
import { useLiveTopics } from '~/composables/useLiveTopics'
import { useKeptFetch } from '~/composables/useKeptFetch'
import { ref, onMounted, computed } from 'vue'

export function useRuns(projectId?: number) {
  const key = projectId === undefined ? 'runs' : `runs:project:${projectId}`
  useLiveTopics(key, [liveTopics.runs])
  return useKeptFetch('/api/runs', { key, query: projectId === undefined ? {} : { projectId }, default: () => [] })
}

export function useRunStats() {
  useLiveTopics('run-stats', [liveTopics.runs])
  return useKeptFetch('/api/runs/stats', { key: 'run-stats', default: () => [] })
}

// Stats bucket by the viewer's local days, which the server can't know, so they wait for hydration.
export function useRunStatsBy(key: 'projectId' | 'workflowId') {
  const { data } = useRunStats()
  const hydrated = ref(false)
  onMounted(() => {
    hydrated.value = true
  })
  return computed(() => {
    const grouped = new Map<number, NonNullable<typeof data.value>>()
    if (!hydrated.value) return new Map<number, RunStats>()
    for (const r of data.value ?? []) {
      const id = r[key]
      if (id !== null) grouped.set(id, [...(grouped.get(id) ?? []), r])
    }
    const now = new Date()
    return new Map([...grouped].map(([id, list]) => [id, computeRunStats(list, now)]))
  })
}
