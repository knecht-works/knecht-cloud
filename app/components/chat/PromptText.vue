<script setup lang="ts">
import { computed, inject } from 'vue'
import { splitPromptTokens } from '#shared/utils/prompt-tokens'
import { PROMPT_TOKEN_NAMES } from '~/utils/chat'
import ChatToken from '~/components/chat/Token.vue'

const props = defineProps<{
  text: string
  // Text from further inside a prompt: a command only counts at the prompt's very start.
  inner?: boolean
}>()

const names = inject(PROMPT_TOKEN_NAMES, null)
const segments = computed(() => {
  const { commands = [], skills = [], agents = [] } = names?.value ?? {}
  return splitPromptTokens(props.text, { commands: props.inner ? [] : commands, skills, agents })
})
</script>

<template>
  <template
    v-for="(segment, i) in segments"
    :key="i"
  >
    <template v-if="segment.kind === 'text'">
      {{ segment.text }}
    </template>
    <ChatToken
      v-else
      :kind="segment.kind"
      :name="segment.name"
      linked
    />
  </template>
</template>
