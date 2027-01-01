import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import { usePromptPicker } from '~/composables/usePromptPicker'
import { agentItemsAt, insertText, type PickerItem } from '~/utils/prompt-picker'

const agents = (['reviewer', 'review', 'docs', 'preview'] as const).map(name => ({ name, description: '', source: 'knecht' as const }))

// Types into a field whose caret is the | and hands back what the field holds after the keys.
async function type(marked: string, ...keys: string[]) {
  const caret = ref(marked.indexOf('|'))
  const text = ref(marked.replace('|', ''))
  const picker = usePromptPicker({
    text: () => text.value,
    items: () => agentItemsAt(text.value, caret.value, agents),
    pick(item: PickerItem) {
      const insert = insertText(text.value, item)
      text.value = text.value.slice(0, item.start) + insert + text.value.slice(item.end)
      caret.value = item.start + insert.length
    },
  })
  picker.open.value = true
  const offered = picker.items.value.map(i => i.label)
  const left: string[] = []
  await nextTick()
  for (const key of keys) {
    if (!picker.onKeydown({ key, preventDefault() {}, stopPropagation() {} } as KeyboardEvent)) left.push(key)
    await nextTick()
  }
  return { text: text.value, offered, left }
}

describe('the list that opens while typing a prompt', () => {
  it('offers agents for an @ that starts a word, the ones that begin with the typed text first', async () => {
    expect((await type('ask @rev|')).offered).toEqual(['@reviewer', '@review', '@preview'])
    expect((await type('line\n@do|')).offered).toEqual(['@docs'])
    expect((await type('mail me@do|')).offered).toEqual([])
    expect((await type('@docs is done|')).offered).toEqual([])
  })

  it('completes the chosen name and leaves one space behind it', async () => {
    expect((await type('ask @rev|', 'ArrowDown', 'Enter')).text).toBe('ask @review ')
    expect((await type('ask @do| about it', 'Tab')).text).toBe('ask @docs about it')
    expect((await type('ask @rev|', 'ArrowUp', 'Enter')).text).toBe('ask @preview ')
  })

  it('leaves Enter to the field once the name is complete, and every key after Escape', async () => {
    expect(await type('ask @docs|', 'Enter')).toMatchObject({ text: 'ask @docs', left: ['Enter'] })
    expect(await type('ask @rev|', 'Escape', 'Enter')).toMatchObject({ text: 'ask @rev', left: ['Enter'] })
  })
})
