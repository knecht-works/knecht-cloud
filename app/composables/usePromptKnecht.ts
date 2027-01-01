import { computed, inject } from 'vue'
import { PROMPT_KNECHTE } from '~/utils/chat'

export function usePromptKnecht(name: () => string | null) {
  const knechte = inject(PROMPT_KNECHTE, null)
  return computed(() => knechte?.value.find(k => k.name === name()))
}
