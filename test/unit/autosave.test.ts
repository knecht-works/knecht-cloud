import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAutosave } from '~/composables/useAutosave'

// A save that stays open until the test answers it.
function setup() {
  const answers: { ok: () => void, fail: () => void }[] = []
  const scope = effectScope()
  const autosave = scope.run(() => useAutosave(() => new Promise<void>((resolve, reject) => {
    answers.push({ ok: resolve, fail: () => reject(new Error('refused')) })
  })))!
  const answer = async (i: number, how: 'ok' | 'fail') => {
    answers[i]![how]()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { ...autosave, answers, answer, scope }
}

describe('useAutosave', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('does not say saved while a newer edit waits for the save in flight', async () => {
    const { schedule, state, answers, answer } = setup()
    schedule()
    await vi.advanceTimersByTimeAsync(800)
    schedule()
    await answer(0, 'ok')
    expect(state.value).toBe('saving')
    await vi.advanceTimersByTimeAsync(800)
    expect(answers).toHaveLength(2)
    await answer(1, 'ok')
    expect(state.value).toBe('saved')
  })

  it('keeps a refused value refused when the save before it lands', async () => {
    const { schedule, invalid, state, error, answer } = setup()
    schedule()
    await vi.advanceTimersByTimeAsync(800)
    invalid('Give the workflow a name')
    await answer(0, 'ok')
    expect([state.value, error.value]).toEqual(['error', 'Give the workflow a name'])
  })
})
