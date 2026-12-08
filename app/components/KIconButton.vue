<script setup lang="ts">
import { UButton, UTooltip } from '#components'

defineOptions({ inheritAttrs: false })

withDefaults(defineProps<{
  icon: string
  label: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  variant?: 'ghost' | 'subtle' | 'solid'
  color?: 'neutral' | 'primary' | 'error'
}>(), {
  size: 'sm',
  variant: 'ghost',
  color: 'neutral',
})
</script>

<template>
  <UTooltip :text="label">
    <UButton
      v-bind="$attrs"
      :icon="icon"
      :aria-label="label"
      :size="size"
      :variant="variant"
      :color="color"
    />
  </UTooltip>
</template>
