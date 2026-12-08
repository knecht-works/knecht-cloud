<script setup lang="ts">
import { ref, onMounted, onUpdated, onBeforeUnmount } from 'vue'

withDefaults(defineProps<{ as?: string }>(), { as: 'div' })

const root = ref<HTMLElement>()
const box = ref<{ x: number, y: number, width: number, height: number } | null>(null)
// Only a box already on screen slides; one that appears or follows a resize just shows up where it belongs.
const slides = ref(false)
let hovered: HTMLElement | null = null

function place(slide: boolean) {
  const el = root.value
  if (!el) return
  const target = hovered?.isConnected ? hovered : el.querySelector<HTMLElement>('[data-nav-active="true"]')
  let next: typeof box.value = null
  if (target) {
    const r = el.getBoundingClientRect()
    const t = target.getBoundingClientRect()
    next = {
      x: t.left - r.left - el.clientLeft + el.scrollLeft,
      y: t.top - r.top - el.clientTop + el.scrollTop,
      width: t.width,
      height: t.height,
    }
  }
  const prev = box.value
  if (prev?.x === next?.x && prev?.y === next?.y && prev?.width === next?.width && prev?.height === next?.height) return
  slides.value = slide && !!prev && !!next
  box.value = next
}

function onOver(e: MouseEvent) {
  const item = (e.target as HTMLElement).closest<HTMLElement>('[data-nav-item]')
  if (!item || item === hovered) return
  hovered = item
  place(true)
}

function onLeave() {
  hovered = null
  place(true)
}

let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(() => place(false))
  observer.observe(root.value!)
})
onUpdated(() => place(true))
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <component
    :is="as"
    ref="root"
    class="k-nav-highlight relative isolate"
    @mouseover="onOver"
    @mouseleave="onLeave"
  >
    <span
      v-if="box"
      data-nav-box
      class="pointer-events-none absolute top-0 left-0 rounded-md border border-default bg-hover ease-out"
      :class="slides ? 'transition-[translate,width,height] duration-200' : ''"
      :style="{ translate: `${box.x}px ${box.y}px`, width: `${box.width}px`, height: `${box.height}px` }"
    />
    <slot />
  </component>
</template>

<style scoped>
/* The box is measured on the client, so the server-rendered page fills the active item itself. */
.k-nav-highlight:not(:has(> [data-nav-box])) :deep([data-nav-active='true']) {
  background: var(--ui-bg-hover);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}
</style>
