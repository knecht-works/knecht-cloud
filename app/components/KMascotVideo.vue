<script setup lang="ts">
import { useTemplateRef, watch } from 'vue'

defineProps<{
  name: string
}>()

// Starts a beat after it appears, from its standing-forward rest frame, instead of
// snapping straight into motion the instant the surrounding state is shown.
const video = useTemplateRef<HTMLVideoElement>('video')
watch(video, (el, _old, onCleanup) => {
  if (!el) return
  const timer = setTimeout(() => el.play().catch(() => {}), 1000)
  onCleanup(() => clearTimeout(timer))
})
</script>

<template>
  <video
    ref="video"
    loop
    muted
    playsinline
    aria-hidden="true"
    :poster="`/mascot/${name}.png`"
    class="h-96 w-auto drop-shadow-mascot motion-reduce:hidden"
  >
    <source
      :src="`/mascot/${name}.mov`"
      type="video/mp4; codecs=hvc1"
    >
    <source
      :src="`/mascot/${name}.webm`"
      type="video/webm"
    >
  </video>
  <img
    :src="`/mascot/${name}.png`"
    alt=""
    class="hidden h-96 w-auto drop-shadow-mascot motion-reduce:block"
  >
</template>
