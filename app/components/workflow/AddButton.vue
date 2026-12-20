<script setup lang="ts">
import { UIcon } from '#components'

const props = withDefaults(defineProps<{
  label: string
  variant?: keyof typeof LAYOUT
  highlight?: boolean
}>(), { variant: 'step' })
</script>

<script lang="ts">
// Left paddings match the cards or rows above, so the plus box starts where their content does.
const LAYOUT = {
  step: 'k-dashed rounded-lg bg-base pl-2.5',
  nested: 'k-dashed rounded-md bg-base pl-2',
  trigger: 'k-dashed rounded-lg bg-base pl-4',
  row: 'pl-4',
} as const
</script>

<template>
  <button
    type="button"
    class="flex w-full cursor-pointer items-center gap-2.5 py-2 pr-3 text-left text-sm font-medium text-muted transition-colors hover:text-default"
    :class="[LAYOUT[props.variant], highlight && 'border-primary!']"
  >
    <span class="grid size-[26px] flex-none place-items-center rounded-md border border-accented bg-elevated text-primary">
      <UIcon
        name="i-lucide-plus"
        class="size-3.5"
      />
    </span>
    {{ label }}
  </button>
</template>
