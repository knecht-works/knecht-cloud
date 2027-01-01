import { computed, reactive, ref, watch, type Ref } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { useAutosave } from '~/composables/useAutosave'
import type { Knecht } from '~/composables/useKnechte'
import { invalidate } from '~/composables/useLiveTopics'

type Field = 'name' | 'description' | 'instructions' | 'avatar'

// One field of a Knecht that saves itself, so a refused name does not hold back the others.
export function useKnechtField<F extends Field>(knecht: Ref<Knecht | undefined>, field: F, delayMs?: number) {
  const stored = computed(() => knecht.value?.[field] ?? null)
  const value = ref(stored.value) as Ref<Knecht[F]>
  const trimmed = () => value.value?.trim() ?? null

  const { state, error, schedule, cancel } = useAutosave(async () => {
    await $fetch(`/api/knechte/${knecht.value!.id}`, { method: 'PATCH', body: { [field]: value.value } })
    await invalidate(liveTopics.knechte)
  }, delayMs)

  watch(value, () => {
    if (trimmed() === stored.value && state.value !== 'saving') cancel()
    else schedule()
  })
  // Someone else's change shows up here, but never over an edit that is not saved yet.
  watch(stored, (next, previous) => {
    if (state.value !== 'saving' && trimmed() === previous) value.value = next as Knecht[F]
  })

  return reactive({ value, state, error: computed(() => error.value.replace(`${field}: `, '')) })
}
