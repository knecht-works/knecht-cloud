import { describe, expect, it } from 'vitest'
import { autoCapacity } from '#server/utils/capacity'

describe('autoCapacity', () => {
  it('never goes below one run in one preview, however small the server', () => {
    expect(autoCapacity(1024)).toEqual({ maxConcurrentRuns: 1, maxRunningPreviews: 1 })
  })

  it('stays within what the settings accept on a very large server', () => {
    expect(autoCapacity(1024 * 1024)).toEqual({ maxConcurrentRuns: 20, maxRunningPreviews: 100 })
  })
})
