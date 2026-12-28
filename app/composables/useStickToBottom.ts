import type { Ref } from 'vue'
import { ref, watch, nextTick } from 'vue'

export function useStickToBottom(el: Ref<HTMLElement | null>, content: () => unknown) {
  const stick = ref(true)

  let top = 0
  // A few px of slack: scrollTop can be off by a subpixel and the flag would never latch.
  // Only scrolling up unlatches it: content that grew since the last scroll also leaves the bottom.
  function onScroll() {
    const node = el.value
    if (!node) return
    if (node.scrollTop + node.clientHeight >= node.scrollHeight - 8) stick.value = true
    else if (node.scrollTop < top) stick.value = false
    top = node.scrollTop
  }

  // No smooth scrolling: its scroll events would unlatch the flag mid-flight.
  watch(content, async () => {
    if (!stick.value) return
    await nextTick()
    el.value?.scrollTo({ top: el.value.scrollHeight })
  }, { immediate: true })

  return { stick, onScroll }
}
