import { computed, reactive, ref, watch, type Ref } from 'vue'
import { useAutosave } from '~/composables/useAutosave'

// One stored value that saves itself and follows changes from elsewhere. An API error names its field first.
export function useSavedField<T extends string | boolean | null>(stored: Ref<T>, field: string, save: (value: T) => Promise<void>, delayMs?: number) {
  const value = ref(stored.value) as Ref<T>
  // What this field last showed or sent. The server may store it tidied up, so it is not compared with that.
  let synced = stored.value

  const { state, error, schedule, cancel } = useAutosave(async () => {
    const sent = value.value
    await save(sent)
    synced = sent
  }, delayMs)

  watch(value, () => {
    if (value.value === synced && state.value !== 'saving') cancel()
    else schedule()
  })
  // Someone else's change shows up here, but never over an edit that is not saved yet.
  watch(stored, (next) => {
    if (state.value === 'saving' || value.value !== synced) return
    synced = next
    value.value = next
  })

  return reactive({ value, state, error: computed(() => error.value.replace(`${field}: `, '')) })
}
