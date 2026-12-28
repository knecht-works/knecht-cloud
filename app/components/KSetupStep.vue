<script setup lang="ts">
import { computed } from 'vue'
import { REPO_CONFIG_FILE } from '#shared/utils/env-spec'
import { UIcon } from '#components'

const props = defineProps<{
  label: string
  hint: string
  state: SetupStepState
  /** Shrinks to the height that is left, so what it holds scrolls in itself. */
  fit?: boolean
  fromRepo?: boolean
}>()

const look = computed(() => ({
  waiting: { icon: 'i-lucide-pencil', name: 'Pick a repository first', mark: 'border-default text-dimmed', line: 'border-accented' },
  open: { icon: 'i-lucide-pencil', name: 'Empty', mark: 'border-primary text-primary', line: 'border-accented' },
  missing: { icon: 'i-lucide-pencil', name: 'Needs your input', mark: 'border-primary bg-primary text-inverted', line: 'border-accented' },
  suggested: { icon: 'i-lucide-wand-sparkles', name: 'Filled in from the repository', mark: 'border-dashed border-(--chart-purple) text-(--chart-purple)', line: 'border-dashed border-(--chart-purple)' },
  done: { icon: 'i-lucide-check', name: 'Done', mark: 'border-transparent bg-(--primary-bg) text-primary', line: 'border-primary' },
}[props.state]))
</script>

<script lang="ts">
export type SetupStepState = 'waiting' | 'open' | 'missing' | 'suggested' | 'done'
</script>

<template>
  <div
    class="group/step grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3 @2xl:gap-x-4"
    :class="fit ? 'min-h-80 shrink grid-rows-[minmax(0,1fr)] @2xl:min-h-64' : 'flex-none'"
  >
    <div class="relative pt-4.5 group-first/step:pt-0.75">
      <span
        class="grid size-9 place-items-center rounded-full border"
        :class="look.mark"
        role="img"
        :aria-label="look.name"
        :title="look.name"
      >
        <UIcon
          :name="look.icon"
          class="size-4"
        />
      </span>
      <!-- Ends right above the mark of the next step. -->
      <span
        class="absolute start-1/2 top-15 -bottom-3 border-s group-first/step:top-11.25 group-last/step:hidden"
        :class="look.line"
      />
    </div>
    <div
      class="grid grid-cols-1 gap-2 border-b border-muted pt-4.5 pb-4.5 group-first/step:pt-0.75 group-last/step:border-0 group-last/step:pb-0 @2xl:grid-cols-[minmax(0,1fr)_var(--step-control)] @2xl:gap-10"
      :class="fit ? 'min-h-0 grid-rows-[auto_minmax(0,1fr)] @2xl:grid-rows-[minmax(0,1fr)]' : 'items-start'"
    >
      <div class="-mt-0.75 min-w-0">
        <div class="text-sm font-medium text-highlighted">
          {{ label }}
        </div>
        <p class="mt-0.5 text-sm text-muted">
          {{ hint }}
        </p>
        <slot name="note" />
      </div>
      <div
        class="min-w-0"
        :class="fit && 'flex min-h-0 flex-col'"
      >
        <slot />
        <p
          v-if="fromRepo"
          class="mt-2 text-sm text-(--status-orange)"
        >
          Set in {{ REPO_CONFIG_FILE }}.
        </p>
      </div>
    </div>
  </div>
</template>
