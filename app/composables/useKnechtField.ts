import { computed, type Ref } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import type { Knecht } from '~/composables/useKnechte'
import { invalidate } from '~/composables/useLiveTopics'
import { useSavedField } from '~/composables/useSavedField'

type Field = 'description' | 'instructions' | 'avatar' | 'autoMemory'

// One field of a Knecht that saves itself, so a refused description does not hold back the others.
export function useKnechtField<F extends Field>(knecht: Ref<Knecht | undefined>, field: F, delayMs?: number) {
  const stored = computed(() => (knecht.value?.[field] ?? null) as Knecht[F])
  return useSavedField(stored, field, async (value) => {
    await $fetch(`/api/knechte/${knecht.value!.id}`, { method: 'PATCH', body: { [field]: value } })
    await invalidate(liveTopics.knechte)
  }, delayMs)
}
