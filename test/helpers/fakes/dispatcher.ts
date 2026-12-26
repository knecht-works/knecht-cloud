import type * as Dispatcher from '#server/daemon/dispatcher'
import { registerFake } from './registry'

export const dispatcher = registerFake({
  dispatches: 0,
  startedNow: [] as number[],
  reset() {
    this.dispatches = 0
    this.startedNow = []
  },
})

export const module = {
  hasRunningWork: () => false,
  runCounts: () => ({ running: 0, queued: 0 }),
  dispatchRuns: () => {
    dispatcher.dispatches++
  },
  startFollowupNow: ({ id }) => {
    dispatcher.startedNow.push(id)
  },
} satisfies typeof Dispatcher
