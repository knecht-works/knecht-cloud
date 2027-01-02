<script setup lang="ts">
import { ref } from 'vue'
import { UIcon } from '#components'

const props = withDefaults(defineProps<{
  title: string
  icon?: string
  accent?: string
  pad?: number
  collapsible?: boolean
}>(), {
  pad: 20,
  collapsible: false,
})

const open = ref(true)
</script>

<template>
  <div class="k-card overflow-hidden">
    <component
      :is="collapsible ? 'button' : 'div'"
      :type="collapsible ? 'button' : undefined"
      class="flex h-10 flex-none items-center gap-2.5 px-4.5"
      :class="[
        open ? 'border-b border-muted' : '',
        collapsible ? 'w-full text-left' : '',
      ]"
      :aria-expanded="collapsible ? open : undefined"
      @click="collapsible && (open = !open)"
    >
      <UIcon
        v-if="icon"
        :name="icon"
        class="size-4"
        :style="{ color: accent ?? 'var(--primary)' }"
      />
      <span class="text-sm font-medium text-default">{{ title }}</span>
      <div
        v-if="$slots.action"
        class="ml-auto flex items-center"
      >
        <slot name="action" />
      </div>
      <UIcon
        v-if="collapsible"
        name="i-lucide-chevron-down"
        class="size-3.5 shrink-0 text-dimmed transition-transform"
        :class="[open ? 'rotate-180' : '', $slots.action ? '' : 'ml-auto']"
      />
    </component>
    <div
      v-show="open"
      class="k-panel-body @container"
      :style="{ padding: `${props.pad}px ${props.pad}px ${props.pad * 0.85}px` }"
    >
      <slot />
    </div>
  </div>
</template>
