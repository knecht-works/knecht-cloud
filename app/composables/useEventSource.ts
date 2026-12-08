import type { MaybeRefOrGetter } from 'vue'
import { watch, toValue, onMounted, onScopeDispose } from 'vue'

// A new url closes the old stream and opens one for the new url; null keeps it closed.
export function useEventSource(url: MaybeRefOrGetter<string | null>, listeners: Record<string, (e: MessageEvent) => void>): void {
  if (import.meta.server) return
  let source: EventSource | undefined
  const close = () => {
    source?.close()
    source = undefined
  }
  // Not in setup: a view loading inside a Suspense would hold its streams next to those of the view it replaces, and browsers allow six connections per host.
  onMounted(() => {
    watch(() => toValue(url), (next) => {
      close()
      if (!next) return
      source = new EventSource(next)
      for (const [name, listener] of Object.entries(listeners)) source.addEventListener(name, listener as EventListener)
    }, { immediate: true })
  })
  onScopeDispose(close)
}
