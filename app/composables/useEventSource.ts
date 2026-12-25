import type { MaybeRefOrGetter } from 'vue'
import { watch, toValue, onMounted, onScopeDispose } from 'vue'
import { openEventSource, type EventSourceListeners, type ReopeningEventSource } from '~/utils/event-source'

// A new url closes the old stream and opens one for the new url; null keeps it closed.
export function useEventSource(url: MaybeRefOrGetter<string | null>, listeners: EventSourceListeners): void {
  if (import.meta.server) return
  let source: ReopeningEventSource | undefined
  // Not in setup: a view loading inside a Suspense would hold its streams next to those of the view it replaces, and browsers allow six connections per host.
  onMounted(() => {
    watch(() => toValue(url), (next) => {
      source?.close()
      source = next ? openEventSource(next, listeners) : undefined
    }, { immediate: true })
  })
  onScopeDispose(() => source?.close())
}
