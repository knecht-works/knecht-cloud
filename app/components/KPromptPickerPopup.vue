<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import type { PickerItem } from '~/utils/prompt-picker'
import KPromptPicker from '~/components/KPromptPicker.vue'

const props = defineProps<{
  items: PickerItem[]
  anchor: () => { top: number, bottom: number, left: number, width: number } | null
}>()
const emit = defineEmits<{ pick: [item: PickerItem] }>()
const index = defineModel<number>('index', { required: true })

// The tallest the list gets, and its distance to the text.
const HEIGHT = 240
const GAP = 4

const position = ref<Record<string, string>>()
function place() {
  const at = props.anchor()
  if (!at) return
  const above = at.bottom + GAP + HEIGHT > window.innerHeight && at.top > HEIGHT
  position.value = {
    left: `${at.left}px`,
    width: `${at.width}px`,
    ...above ? { bottom: `${window.innerHeight - at.top + GAP}px` } : { top: `${at.bottom + GAP}px` },
  }
}

watch(() => props.items, place, { flush: 'post' })
onMounted(() => {
  place()
  window.addEventListener('scroll', place, { capture: true, passive: true })
  window.addEventListener('resize', place)
})
onUnmounted(() => {
  window.removeEventListener('scroll', place, { capture: true })
  window.removeEventListener('resize', place)
})
</script>

<template>
  <Teleport to="body">
    <KPromptPicker
      v-if="position"
      v-model:index="index"
      :items="items"
      class="fixed z-50"
      :style="position"
      @pick="emit('pick', $event)"
    />
  </Teleport>
</template>
