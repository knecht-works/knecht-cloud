<script setup lang="ts">
import type { RunStats } from '#shared/utils/run-stats'
import { computed } from 'vue'
import KSparkline from '~/components/KSparkline.vue'

const props = defineProps<{
  stats?: RunStats | null
}>()

const daily = computed(() => props.stats?.days.map(d => d.success + d.failed) ?? Array.from({ length: 14 }, () => 0))
</script>

<template>
  <KSparkline
    :values="daily"
    :class="(stats?.rate.value ?? 100) < 80 ? 'text-error' : 'text-primary'"
  />
</template>
