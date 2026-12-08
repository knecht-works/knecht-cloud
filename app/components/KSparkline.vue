<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  values: number[]
}>()

const points = computed(() => {
  const max = Math.max(...props.values) || 1
  const step = 100 / (props.values.length - 1)
  return props.values.map((v, i) => `${i * step},${34 - (v / max) * 32}`).join(' ')
})
</script>

<template>
  <svg
    v-if="values.length > 1"
    viewBox="0 0 100 36"
    preserveAspectRatio="none"
    class="min-w-0"
    aria-hidden="true"
  >
    <polyline
      :points="points"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linejoin="round"
      vector-effect="non-scaling-stroke"
    />
  </svg>
</template>
