import { liveTopics } from '#shared/utils/live-topics'
import type { LogRun } from '~/components/KRunLog.vue'
import type { RunStatus } from '~/utils/dashboard'
import { runLogTimeline } from '~/utils/run-log'
import { useFetch, $fetch } from '#imports'
import { watch, computed, shallowRef } from 'vue'
import { isActiveStatus } from '#shared/utils/run'
import { useRunLog } from '~/composables/useRunLog'
import { onLiveTopics } from '~/composables/useLiveTopics'

export interface SessionRun {
  id: number
  kind: 'workflow' | 'mention'
  workflow: string
  status: RunStatus
  retryLogStarts: number[]
  startedAt: string | number | Date | null
  finishedAt: string | number | Date | null
}

// Finished runs load once per status change; only one run streams, as follow-ups keep appending to it.
export function useSessionLogs(sessionId: number, runs: () => SessionRun[], followupActive: () => boolean) {
  const { data, refresh } = useFetch(`/api/sessions/${sessionId}/logs`, { key: `session-logs:${sessionId}`, immediate: false, default: () => [] })
  // Immediate instead of the fetch's own: that skips data the view of the session's previous run still holds, however old.
  if (import.meta.client) watch(() => runs().map(r => `${r.id}:${r.status}`).join(), () => refresh(), { immediate: true })

  const workflowRuns = computed(() => runs().filter(r => r.kind === 'workflow').sort((a, b) => a.id - b.id))
  const streamedId = computed(() =>
    workflowRuns.value.find(r => isActiveStatus(r.status))?.id ?? workflowRuns.value.at(-1)?.id ?? null)

  const streamedLog = useRunLog(streamedId)
  const streamedSteps = shallowRef<{ runId: number, steps: (typeof data.value)[number]['steps'] } | null>(null)
  // The initial load and a live event can overlap; a slower, older response must not overwrite a newer one.
  let latest = 0
  async function loadStreamedSteps() {
    const runId = streamedId.value
    if (!runId) return
    const request = ++latest
    const steps = await $fetch(`/api/runs/${runId}/steps`)
    if (request === latest && runId === streamedId.value) streamedSteps.value = { runId, steps }
  }
  if (import.meta.client) watch(streamedId, loadStreamedSteps, { immediate: true })
  onLiveTopics(() => streamedId.value ? [liveTopics.run(streamedId.value)] : [], loadStreamedSteps)

  return computed<LogRun[]>(() => {
    const loaded = new Map(data.value.map(l => [l.runId, l]))
    return workflowRuns.value.map((r) => {
      const streamed = r.id === streamedId.value
      const steps = (streamed && streamedSteps.value?.runId === r.id ? streamedSteps.value.steps : null) ?? loaded.get(r.id)?.steps ?? []
      return {
        id: r.id,
        label: r.workflow,
        log: (streamed && streamedLog.value) || (loaded.get(r.id)?.log ?? ''),
        rows: runLogTimeline(steps, r),
        retryStarts: r.retryLogStarts,
        live: streamed && (isActiveStatus(r.status) || followupActive()),
        status: r.status,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
      }
    })
  })
}
