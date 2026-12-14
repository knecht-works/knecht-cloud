<script setup lang="ts">
import { ref } from 'vue'
import { UInput } from '#components'
import { useElementWidth } from '~/composables/useElementWidth'

defineOptions({ inheritAttrs: false })

defineProps<{
  unit: string
}>()

const model = defineModel<number>()

// The number stepper sits at the end of the text, so the padding has to clear the unit however long it is.
const unitEl = ref<HTMLElement>()
const unitWidth = useElementWidth(unitEl)
</script>

<template>
  <UInput
    v-model.number="model"
    type="number"
    v-bind="$attrs"
    :style="unitWidth === null ? undefined : { '--unit-w': `${unitWidth}px` }"
    :ui="{ base: 'pe-[calc(var(--unit-w,1.5rem)+1.25rem)]', trailing: 'pe-3' }"
  >
    <template #trailing>
      <span
        ref="unitEl"
        class="text-xs text-dimmed"
      >{{ unit }}</span>
    </template>
  </UInput>
</template>
