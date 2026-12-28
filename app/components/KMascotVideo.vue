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
  const ext = el.canPlayType('video/mp4; codecs=hvc1') ? 'mov' : 'webm'
  const wait = new Promise(resolve => setTimeout(resolve, 400))
  let url = ''
  let gone = false
  // Played from a blob: the server answers without Range, and without it Chrome cannot seek back to `loopFrom`.
  fetch(`/mascot/${props.name}.${ext}`)
    .then(res => res.blob())
    .then(async (blob) => {
      await wait
      if (gone) return
      url = URL.createObjectURL(blob)
      el.src = url
      await el.play()
    })
    .catch(() => {})
  onCleanup(() => {
    gone = true
    if (url) URL.revokeObjectURL(url)
  })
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
  <!-- The files have an empty strip above the head, which would push Knecht off centre. -->
  <video
    ref="video"
    :loop="loopFrom === undefined"
    muted
    playsinline
    aria-hidden="true"
    :poster="`/mascot/${name}.png`"
    class="aspect-818/644 w-[calc(var(--mascot-h,20rem)*818/644)] object-cover object-bottom motion-reduce:hidden"
    @ended="repeat"
  />
  <img
    :src="`/mascot/${name}.png`"
    alt=""
    class="hidden aspect-818/644 w-[calc(var(--mascot-h,20rem)*818/644)] object-cover object-bottom motion-reduce:block"
  >
</template>
