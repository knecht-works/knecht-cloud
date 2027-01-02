<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useElementWidth } from '~/composables/useElementWidth'
import { UTooltip } from '#components'

const props = defineProps<{
  names: string[]
  empty: string
}>()

const GAP = 6
const MORE_WIDTH = 36

const root = ref<HTMLElement>()
const measure = ref<HTMLElement>()
const width = useElementWidth(root)
const fit = ref(2)

const shown = computed(() => props.names.slice(0, fit.value))

function layout() {
  if (width.value == null || !measure.value) return
  let used = 0
  let count = 0
  for (const [i, chip] of [...measure.value.children].entries()) {
    used += (chip as HTMLElement).offsetWidth + (i ? GAP : 0)
    const hasMore = i < props.names.length - 1
    if (used + (hasMore ? GAP + MORE_WIDTH : 0) > width.value) break
    count++
  }
  fit.value = Math.max(count, 1)
}

watch([width, () => props.names], layout, { flush: 'post' })
</script>

<template>
  <div
    ref="root"
    class="relative min-w-0 overflow-hidden"
  >
    <div
      ref="measure"
      aria-hidden="true"
      class="invisible absolute flex gap-1.5 whitespace-nowrap"
    >
      <span
        v-for="p in names"
        :key="p"
        class="k-code text-xs"
      >{{ p }}</span>
    </div>
    <UTooltip
      :text="names.join(', ')"
      :disabled="names.length <= shown.length"
    >
      <div class="flex gap-1.5 overflow-hidden">
        <span
          v-for="p in shown"
          :key="p"
          class="k-code min-w-0 truncate text-xs"
        >{{ p }}</span>
        <span
          v-if="names.length > shown.length"
          class="k-code flex-none text-xs"
        >+{{ names.length - shown.length }}</span>
        <span
          v-if="!names.length"
          class="text-sm text-muted"
        >{{ empty }}</span>
      </div>
    </UTooltip>
  </div>
</template>
