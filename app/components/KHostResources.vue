<script setup lang="ts">
import { computed } from 'vue'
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
  const list: { label: string, value: string, share: number, tone: Tone }[] = []
  for (const [label, usage] of [['Memory', pressure.value?.memory], ['Disk', pressure.value?.disk]] as const) {
    if (!usage) continue
    const share = usage.usedBytes / usage.totalBytes
    list.push({ label, value: `${Math.round(share * 100)}%`, share, tone: LEVEL_TONE[usage.level] })
  }
  // At the limit the next preview stops another one, and the next run waits.
  for (const [label, usage] of [['Previews', capacity.value?.previews], ['Runs', capacity.value?.runs]] as const) {
    // Kept in place until it is known, or the panels below move down.
    if (!usage) list.push({ label, value: '…', share: 0, tone: 'primary' })
    else list.push({ label, value: `${usage.running} of ${usage.limit}`, share: usage.running / usage.limit, tone: usage.running >= usage.limit ? 'warning' : 'primary' })
  }
  return list
})
</script>

<template>
  <div class="@container mb-4.5">
    <div class="grid grid-cols-1 gap-4 @xl:grid-cols-2 @5xl:grid-cols-4">
      <KMetric
        v-for="m in metrics"
        :key="m.label"
        :label="m.label"
        :value="m.value"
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
