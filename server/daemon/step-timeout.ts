import { AsyncLocalStorage } from 'node:async_hooks'

interface Clock {
  pause: () => () => void
}

const clocks = new AsyncLocalStorage<Clock>()

export interface StepTimeout {
  signal: AbortSignal
  run: <T>(fn: () => Promise<T>) => Promise<T>
  clear: () => void
}

export function stepTimeout(seconds: number): StepTimeout {
  const controller = new AbortController()
  let remaining = seconds * 1000
  let startedAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pauses = 0
  let cleared = false

  const start = () => {
    startedAt = Date.now()
    timer = setTimeout(() => controller.abort(new DOMException(`Step timed out after ${seconds}s`, 'TimeoutError')), remaining)
  }
  const pause = () => {
    if (pauses++ === 0 && timer) {
      clearTimeout(timer)
      timer = undefined
      remaining -= Date.now() - startedAt
    }
    let resumed = false
    return () => {
      if (resumed) return
      resumed = true
      if (--pauses === 0 && !cleared && !controller.signal.aborted) start()
    }
  }
  start()

  return {
    signal: controller.signal,
    run: fn => clocks.run({ pause }, fn),
    clear: () => {
      cleared = true
      clearTimeout(timer)
    },
  }
}

// Time spent here does not count against the running step's timeout.
export async function untimed<T>(fn: () => Promise<T>): Promise<T> {
  const resume = clocks.getStore()?.pause()
  try {
    return await fn()
  }
  finally {
    resume?.()
  }
}
