<script setup lang="ts">
import { usePromptKnecht } from '~/composables/usePromptKnecht'
import { NuxtLink } from '#components'

const props = defineProps<{ name: string | null }>()

const knecht = usePromptKnecht(() => props.name)
</script>

<template>
  <NuxtLink
    v-if="knecht"
    :to="`/knechte/${knecht.id}`"
    class="transition-colors hover:text-highlighted"
  >
    <slot />
  </NuxtLink>
  <span v-else><slot /></span>
</template>
