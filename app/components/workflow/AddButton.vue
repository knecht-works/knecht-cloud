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
  step: 'k-dashed rounded-lg bg-default py-3 pl-2.5',
  nested: 'k-dashed rounded-md bg-default py-2 pl-2',
  trigger: 'k-dashed rounded-lg bg-default py-3 pl-2.5',
  row: 'py-2 pl-4',
} as const
const LARGE = new Set<keyof typeof LAYOUT>(['step', 'trigger'])
</script>

<template>
  <button
    type="button"
    class="flex w-full cursor-pointer items-center gap-2.5 pr-3 text-left text-sm font-medium text-muted transition-colors hover:text-default"
    :class="[LAYOUT[props.variant], highlight && 'border-primary!']"
  >
    <span
      class="grid flex-none place-items-center border border-accented bg-elevated text-primary"
      :class="LARGE.has(props.variant) ? 'size-[34px] rounded-lg' : 'size-[26px] rounded-md'"
    >
      <UIcon
        name="i-lucide-plus"
        :class="LARGE.has(props.variant) ? 'size-4' : 'size-3.5'"
      />
    </span>
    {{ label }}
  </button>
</template>
