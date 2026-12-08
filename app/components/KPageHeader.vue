<script setup lang="ts">
import KStepIcon from '~/components/KStepIcon.vue'

defineProps<{
  icon: string
  iconColor?: string
  favicon?: string | null
}>()
</script>

<template>
  <header class="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 pt-1">
    <div class="flex min-w-0 flex-[1_1_16rem] items-center gap-4">
      <span
        v-if="favicon"
        class="grid size-12 flex-none place-items-center rounded-[10px] border border-default bg-accented"
      >
        <img
          :src="favicon"
          alt=""
          class="size-6 object-contain"
        >
      </span>
      <KStepIcon
        v-else
        :icon="icon"
        :color="iconColor"
        :size="48"
        :radius="10"
      />
      <div class="min-w-0 flex-1">
        <div class="flex min-w-0 items-center gap-2.5">
          <slot />
        </div>
        <div
          v-if="$slots.sub"
          class="mt-1 flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-muted"
        >
          <slot name="sub" />
        </div>
      </div>
    </div>
    <div
      v-if="$slots.actions"
      class="flex flex-none items-center gap-2.5"
    >
      <slot name="actions" />
    </div>
  </header>
</template>
