import { ref, onScopeDispose } from 'vue'
import { errMsg } from '~/utils/dashboard'

export function useAutosave(save: () => Promise<void>, delayMs = 800) {
  const state = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const error = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined
  // Counts what the state is about: a save that ends after a newer edit has nothing to say.
  let revision = 0
  let failed = false
  // Saves are chained: a schedule() firing while a request is in flight waits
  // for it instead of racing it, so PATCHes can't persist out of order.
  let chain: Promise<void> = Promise.resolve()

  function run(): Promise<void> {
    timer = undefined
    failed = false
    chain = chain.then(async () => {
      const saving = revision
      state.value = 'saving'
      try {
        await save()
        if (saving !== revision) return
        state.value = 'saved'
      }
      catch (e) {
        if (saving !== revision) return
        failed = true
        state.value = 'error'
        error.value = errMsg(e, 'Not saved')
      }
    })
    return chain
  }

  function settle() {
    revision++
    failed = false
    clearTimeout(timer)
    timer = undefined
  }

  function schedule() {
    settle()
    error.value = ''
    state.value = 'saving'
    timer = setTimeout(run, delayMs)
  }

  function invalid(message: string) {
    settle()
    state.value = 'error'
    error.value = message
  }

  function cancel() {
    settle()
    error.value = ''
    state.value = 'idle'
  }

  // Resolves to whether everything is saved. A failed save gets another try.
  async function flush(): Promise<boolean> {
    if (timer !== undefined || failed) {
      clearTimeout(timer)
      await run()
    }
    else {
      await chain
    }
    return state.value !== 'error'
  }

  // A pending save goes out as soon as focus leaves a field or the page is
  // about to unload: the debounce window must not swallow the last edit.
  const flushPending = () => {
    if (timer !== undefined) void flush()
  }
  if (import.meta.client) {
    document.addEventListener('focusout', flushPending)
    window.addEventListener('pagehide', flushPending)
  }

  onScopeDispose(() => {
    if (import.meta.client) {
      document.removeEventListener('focusout', flushPending)
      window.removeEventListener('pagehide', flushPending)
    }
    void flush()
  })

  return { state, error, schedule, invalid, cancel, flush }
}
