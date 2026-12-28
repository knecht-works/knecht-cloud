<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import KMascotVideo from '~/components/KMascotVideo.vue'
import { UButton, UIcon } from '#components'

const KNECHT = { working: { name: 'mascotWorking', loopFrom: 1 }, dancing: { name: 'mascotDance' } }

defineProps<{
  icon?: string
  knecht?: 'working' | 'dancing'
  actionLabel?: string
  actionTo?: RouteLocationRaw
  actionDisabled?: boolean
}>()
defineEmits<{ action: [] }>()
</script>

<template>
  <p
    v-if="!icon && !knecht"
    class="text-sm text-muted"
  >
    <slot />
  </p>
  <div
    v-else
    class="flex flex-col items-center px-6 py-14 text-center"
    :class="knecht ? 'gap-6' : 'gap-3'"
  >
    <KMascotVideo
      v-if="knecht"
      v-bind="KNECHT[knecht]"
    />
    <UIcon
      v-else-if="icon"
      :name="icon"
      class="size-7 text-dimmed"
    />
    <p class="max-w-105 text-sm text-muted">
      <slot />
    </p>
    <UButton
      v-if="actionLabel"
      :label="actionLabel"
      :to="actionTo"
      :disabled="actionDisabled"
      color="neutral"
      variant="subtle"
      @click="$emit('action')"
    />
  </div>
</template>
