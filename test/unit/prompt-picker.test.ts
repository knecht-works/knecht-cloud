import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import { usePromptPicker } from '~/composables/usePromptPicker'
import { insertText, promptItemsAt, type PickerItem, type PromptCatalog } from '~/utils/prompt-picker'

const entries = (...names: string[]) => names.map(name => ({ name, description: '', source: 'global' as const }))
const catalog: PromptCatalog = {
  agents: entries('reviewer', 'review', 'docs', 'preview'),
  commands: entries('deploy', 'git/commit'),
  skills: entries('deploy', 'design'),
  variables: [{ path: 'run.id', hint: '' }, { path: 'inputs.title', hint: '' }],
}

// Types into a field whose caret is the | and hands back what the field holds after the keys.
async function type(marked: string, ...keys: string[]) {
  const caret = ref(marked.indexOf('|'))
  const text = ref(marked.replace('|', ''))
  const picker = usePromptPicker({
    text: () => text.value,
    items: () => promptItemsAt(text.value, caret.value, catalog),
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

  it('offers commands only at the very start, skills after any space', async () => {
    expect((await type('/de|')).offered).toEqual(['/deploy', '/design'])
    expect((await type('/git/c|')).offered).toEqual(['/git/commit'])
    expect((await type('use /de|')).offered).toEqual(['/deploy', '/design'])
    expect((await type('use /git|')).offered).toEqual([])
    expect((await type('/de| the shop')).offered).toEqual(['/deploy', '/design'])
  })

  it('completes a variable and reuses the brackets that are already there', async () => {
    expect((await type('run {{ ru| }} now', 'Enter')).text).toBe('run {{ run.id }} now')
    expect((await type('run {{inp|', 'Tab')).text).toBe('run {{ inputs.title }}')
    expect((await type('run {{ run.id }}|')).offered).toEqual([])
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
