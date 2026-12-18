import type * as Dispatcher from '#server/daemon/dispatcher'
import { registerFake } from './registry'

export const dispatcher = registerFake({
  dispatches: 0,
  reset() {
    this.dispatches = 0
  },
})

export const module = {
  hasRunningWork: () => false,
  runCounts: () => ({ running: 0, queued: 0 }),
  dispatchRuns: () => {
    dispatcher.dispatches++
  },
} satisfies typeof Dispatcher
