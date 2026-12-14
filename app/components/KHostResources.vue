<script setup lang="ts">
import { computed } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import type { PressureLevel } from '#shared/utils/host-pressure'
import { useHostPressure } from '~/composables/useHostPressure'
import { useCapacityUsage } from '~/composables/useCapacityUsage'
import KMetric from '~/components/KMetric.vue'
import KProgressRing from '~/components/KProgressRing.vue'

const { data: pressure } = useHostPressure()
const { data: capacity } = useCapacityUsage()

type Tone = 'primary' | 'warning' | 'error'
const LEVEL_TONE: Record<PressureLevel, Tone> = { ok: 'primary', tight: 'warning', full: 'error' }

const metrics = computed(() => {
  const list: { label: string, value: string, detail?: string, share: number, tone: Tone }[] = []
  for (const [label, usage] of [['Memory', pressure.value?.memory], ['Disk', pressure.value?.disk]] as const) {
    if (!usage) continue
    const share = usage.usedBytes / usage.totalBytes
    list.push({ label, value: `${Math.round(share * 100)}%`, detail: `${formatBytes(usage.usedBytes)} of ${formatBytes(usage.totalBytes)}`, share, tone: LEVEL_TONE[usage.level] })
  }
  const { previews, runs } = capacity.value ?? {}
  // At the limit the next preview stops another one, and the next run waits.
  if (previews) {
    list.push({ label: 'Previews', value: `${previews.running} of ${previews.limit}`, share: previews.running / previews.limit, tone: previews.running >= previews.limit ? 'warning' : 'primary' })
  }
  if (runs) {
    list.push({ label: 'Runs', value: `${runs.running} of ${runs.limit}`, detail: runs.queued ? `${runs.queued} queued` : undefined, share: runs.running / runs.limit, tone: runs.running >= runs.limit ? 'warning' : 'primary' })
  }
  return list
})
</script>

<template>
  <div
    v-if="metrics.length"
    class="@container mb-4.5"
  >
    <div class="grid grid-cols-1 gap-4 @xl:grid-cols-2 @5xl:grid-cols-4">
      <KMetric
        v-for="m in metrics"
        :key="m.label"
        :label="m.label"
        :value="m.value"
        :delta="m.detail"
        delta-color="var(--text-muted)"
      >
        <KProgressRing
          :value="m.share"
          :size="44"
          :tone="m.tone"
        />
      </KMetric>
    </div>
  </div>
</template>
