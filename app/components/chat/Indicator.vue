<script setup lang="ts">
import { ref, watch } from 'vue'
import { UChatShimmer } from '#components'
import KSpinner from '~/components/KSpinner.vue'

const props = defineProps<{ text: string }>()

const CHARS = 'abcdefghijklmnopqrstuvwxyz'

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
  <div class="flex h-6 items-center overflow-hidden text-sm text-muted">
    <KSpinner class="mr-2 size-3.5 shrink-0" />
    <UChatShimmer :text="text" />
  </div>
</template>
