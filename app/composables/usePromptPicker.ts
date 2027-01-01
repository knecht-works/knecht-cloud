import { computed, ref, watch } from 'vue'
import type { PickerItem } from '~/utils/prompt-picker'

export function usePromptPicker(opts: {
  text: () => string
  items: () => PickerItem[]
  pick: (item: PickerItem) => void
}) {
  const open = ref(false)
  const items = computed(() => open.value ? opts.items() : [])
  const index = ref(0)
  watch(items, () => {
    index.value = 0
  })

  // Enter on a name that is already complete belongs to the field: it sends the message or starts a new line.
  function completes(key: string, item: PickerItem) {
    const typed = opts.text().slice(item.start, item.end)
    return typed !== item.insert && (key === 'Tab' || (key === 'Enter' && typed !== item.label))
  }

  // Bound in the capture phase, so the field's own handlers see nothing of a key the picker used.
  function onKeydown(e: KeyboardEvent): boolean {
    const count = items.value.length
    const item = items.value[index.value]
    if (!item) return false
    if (e.key === 'ArrowDown') index.value = (index.value + 1) % count
    else if (e.key === 'ArrowUp') index.value = (index.value + count - 1) % count
    else if (e.key === 'Escape') open.value = false
    else if (!e.shiftKey && completes(e.key, item)) opts.pick(item)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  return { open, items, index, onKeydown }
}
