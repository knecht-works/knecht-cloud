import { effectScope, nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSavedField } from '~/composables/useSavedField'

// Stores what it gets the way the server does: without the extra spaces.
function setup(initial: string) {
  const stored = ref(initial)
  const field = effectScope().run(() => useSavedField(stored, 'text', async (value) => {
    stored.value = value.replace(/\s+/g, ' ').trim()
    await nextTick()
  }))!
  const type = async (text: string) => {
    field.value = text
    await vi.advanceTimersByTimeAsync(1000)
  }
  const changeElsewhere = async (text: string) => {
    stored.value = text
    await nextTick()
  }
  return { stored, field, type, changeElsewhere }
}

describe('a field that saves itself', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('leaves the text alone while it is typed, and still follows a later change from elsewhere', async () => {
    const { stored, field, type, changeElsewhere } = setup('One')
    await type('One  two ')
    expect([field.value, stored.value]).toEqual(['One  two ', 'One two'])
    await changeElsewhere('From someone else')
    expect(field.value).toBe('From someone else')
  })

  it('keeps an edit that is not saved yet when the value changes elsewhere', async () => {
    const { stored, field, changeElsewhere } = setup('One')
    field.value = 'Mine'
    await nextTick()
    await changeElsewhere('From someone else')
    expect(field.value).toBe('Mine')
    await vi.advanceTimersByTimeAsync(1000)
    expect(stored.value).toBe('Mine')
  })
})
