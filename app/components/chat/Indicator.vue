<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { setInterval } from '#imports'
import { UChatShimmer } from '#components'

const props = defineProps<{ text: string }>()

const STEPS = [
  [[5, 6, 9, 10], [1, 4, 7, 8, 11, 14], [0, 3, 12, 15], [1, 4, 7, 8, 11, 14], [5, 6, 9, 10]],
  [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11], [12, 13, 14, 15]],
  [[0], [3], [15], [12]],
  [[5, 6, 9, 10], [1, 2, 4, 7, 8, 11, 13, 14], [0, 3, 12, 15]],
  [[0], [1], [2], [3], [7], [6], [5], [4], [8], [9], [10], [11], [15], [14], [13], [12]],
  [[0], [1, 4], [2, 5, 8], [3, 6, 9, 12], [7, 10, 13], [11, 14], [15]],
  [[0], [1], [2], [3], [7], [11], [15], [14], [13], [12], [8], [4], [5], [6], [10], [9]],
  [[0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15]],
].flat().map(dots => new Set(dots))

const CHARS = 'abcdefghijklmnopqrstuvwxyz'

const step = ref(0)
const lit = computed(() => STEPS[step.value]!)
let dotsTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  dotsTimer = setInterval(() => {
    step.value = (step.value + 1) % STEPS.length
  }, 120)
})
onUnmounted(() => clearInterval(dotsTimer))

const text = ref(props.text)

let scrambling = 0
function scramble(from: string, to: string) {
  const length = Math.max(from.length, to.length)
  const frames = 15
  let frame = 0
  const id = ++scrambling
  const step = () => {
    if (id !== scrambling) return
    frame++
    const progress = (frame / frames) * length
    let out = ''
    for (let i = 0; i < length; i++) {
      if (i < progress - 2) out += to[i] ?? ''
      else if (i < progress) out += CHARS[Math.floor(Math.random() * CHARS.length)]
      else out += from[i] ?? ''
    }
    text.value = frame < frames ? out : to
    if (frame < frames) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

watch(() => props.text, (to, from) => scramble(from, to))
</script>

<template>
  <div class="flex h-6 items-center gap-2 overflow-hidden px-1 text-sm text-muted">
    <svg
      class="mx-px size-3.5 shrink-0"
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
    <UChatShimmer :text="text" />
  </div>
</template>
