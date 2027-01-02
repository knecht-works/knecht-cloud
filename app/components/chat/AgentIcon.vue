<script setup lang="ts">
import { usePromptKnecht } from '~/composables/usePromptKnecht'
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import { UIcon } from '#components'

const props = defineProps<{ name: string | null }>()

const knecht = usePromptKnecht(() => props.name)
</script>

<template>
  <KKnechtAvatar
    v-if="knecht"
    :avatar="knecht.avatar"
  />
  <UIcon
    v-else
    name="i-lucide-bot"
  />
</template>
