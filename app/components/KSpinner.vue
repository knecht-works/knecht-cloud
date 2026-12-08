<script lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { setInterval } from '#imports'

const PATTERNS = [
  [[5, 6, 9, 10], [1, 4, 7, 8, 11, 14], [0, 3, 12, 15], [1, 4, 7, 8, 11, 14], [5, 6, 9, 10]],
  [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11], [12, 13, 14, 15]],
  [[0], [3], [15], [12]],
  [[5, 6, 9, 10], [1, 2, 4, 7, 8, 11, 13, 14], [0, 3, 12, 15]],
  [[0], [1], [2], [3], [7], [6], [5], [4], [8], [9], [10], [11], [15], [14], [13], [12]],
  [[0], [1, 4], [2, 5, 8], [3, 6, 9, 12], [7, 10, 13], [11, 14], [15]],
  [[0], [1], [2], [3], [7], [11], [15], [14], [13], [12], [8], [4], [5], [6], [10], [9]],
  [[0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15]],
]
const STEPS = PATTERNS.flat().map(dots => new Set(dots))

// One clock for every spinner on the page, so several of them step in sync.
const step = ref(0)
let mounted = 0
let timer: ReturnType<typeof setInterval> | undefined
</script>

<script setup lang="ts">
const lit = computed(() => STEPS[step.value]!)

onMounted(() => {
  if (mounted++ > 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  timer = setInterval(() => {
    step.value = (step.value + 1) % STEPS.length
  }, 120)
})
onUnmounted(() => {
  if (--mounted === 0) clearInterval(timer)
})
</script>

<template>
  <svg
    width="1em"
    height="1em"
    viewBox="0 0 14 14"
    fill="currentColor"
    aria-hidden="true"
  >
    <rect
      v-for="i in 16"
      :key="i"
      :x="((i - 1) % 4) * 4"
      :y="Math.floor((i - 1) / 4) * 4"
      width="2"
      height="2"
      rx="0.5"
      class="transition-opacity duration-100"
      :class="lit.has(i - 1) ? 'opacity-100' : 'opacity-20'"
    />
  </svg>
</template>
