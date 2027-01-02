<script setup lang="ts">
import { useSlots } from 'vue'
import { UModal } from '#components'

const open = defineModel<boolean>('open', { required: true })

withDefaults(defineProps<{
  title?: string
  description?: string
  size?: 'sm' | 'md' | 'lg' | 'xl'
  minHeight?: number
  fixedHeight?: boolean
}>(), {
  size: 'sm',
})

const slots = useSlots()

// Centering by translate can end on half a pixel, and every line would shift as soon as the content scrolls.
const CENTERED = 'inset-0 m-auto h-fit translate-none'
const WIDTH = { sm: 'max-w-lg', md: 'max-w-2xl', lg: 'max-w-4xl', xl: 'max-w-6xl' }
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    :description="description"
    :ui="{
      content: [CENTERED, WIDTH[size]],
      header: 'flex-none',
      wrapper: 'min-w-0',
      body: slots.footer ? 'border-b-0 pb-2 sm:pb-2' : 'border-b-0',
      footer: 'flex-none justify-end gap-2',
    }"
  >
    <template
      v-if="$slots.title"
      #title
    >
      <slot name="title" />
    </template>
    <template
      v-if="$slots.description"
      #description
    >
      <slot name="description" />
    </template>
    <template
      v-if="$slots.content"
      #content
    >
      <slot name="content" />
    </template>
    <template
      v-if="$slots.default"
      #body
    >
      <!-- Capped by the room left beside header, footer and margins, so a short screen does not scroll through empty space. -->
      <div
        class="flex flex-col"
        :style="minHeight ? { [fixedHeight ? 'height' : 'minHeight']: `min(${minHeight}px, calc(100dvh - 18rem))` } : undefined"
      >
        <slot />
      </div>
    </template>
    <template
      v-if="$slots.footer"
      #footer
    >
      <slot name="footer" />
    </template>
  </UModal>
</template>
