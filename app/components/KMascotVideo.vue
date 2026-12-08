<script setup lang="ts">
import { useTemplateRef, watch } from 'vue'

const props = defineProps<{
  name: string
  loopFrom?: number
}>()

// Starts a beat after it appears, from its standing-forward rest frame, instead of
// snapping straight into motion the instant the surrounding state is shown.
const video = useTemplateRef<HTMLVideoElement>('video')
watch(video, (el, _old, onCleanup) => {
  if (!el) return
  const timer = setTimeout(() => el.play().catch(() => {}), 1000)
  onCleanup(() => clearTimeout(timer))
})

// The seconds before `loopFrom` are an intro out of the rest frame, only what follows repeats.
function repeat() {
  const el = video.value
  if (!el) return
  el.currentTime = props.loopFrom ?? 0
  el.play().catch(() => {})
}
</script>

<template>
  <video
    ref="video"
    :loop="loopFrom === undefined"
    muted
    playsinline
    aria-hidden="true"
    :poster="`/mascot/${name}.png`"
    class="aspect-818/768 h-[var(--mascot-h,24rem)] w-auto motion-reduce:hidden"
    @ended="repeat"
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
    class="hidden aspect-818/768 h-[var(--mascot-h,24rem)] w-auto motion-reduce:block"
  >
</template>
