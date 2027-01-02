import { computed, inject, provide } from 'vue'
import type { AgentCatalogEntry } from '#shared/utils/agent-config'
import { useKnechte } from '~/composables/useKnechte'
import { PROMPT_KNECHTE } from '~/utils/chat'

export function usePromptKnecht(name: () => string | null) {
  const knechte = inject(PROMPT_KNECHTE, null)
  return computed(() => knechte?.value.find(k => k.name === name()))
}

// An agent of the same name in the global config or the project replaces a Knecht.
export function providePromptKnechte(agents: () => AgentCatalogEntry[]) {
  const { data: knechte } = useKnechte()
  provide(PROMPT_KNECHTE, computed(() => knechte.value.filter(k => agents().some(a => a.source === 'knecht' && a.name === k.name))))
}
