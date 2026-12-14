import { describe, expect, it } from 'vitest'
import { autoCapacity } from '#server/utils/capacity'

describe('autoCapacity', () => {
  it.each([
    { host: '4 GB', mb: 3900, runs: 1, previews: 1 },
    { host: '6 GB', mb: 5910, runs: 1, previews: 4 },
    { host: '8 GB', mb: 7940, runs: 2, previews: 5 },
    { host: '16 GB', mb: 15990, runs: 4, previews: 15 },
    { host: '32 GB', mb: 32090, runs: 8, previews: 34 },
  ])('gives a $host server $runs parallel runs and $previews running previews', ({ mb, runs, previews }) => {
    expect(autoCapacity(mb)).toEqual({ maxConcurrentRuns: runs, maxRunningPreviews: previews })
  })

  it('never goes below one run in one preview, however small the server', () => {
    expect(autoCapacity(1024)).toEqual({ maxConcurrentRuns: 1, maxRunningPreviews: 1 })
  })

  it('stays within what the settings accept on a very large server', () => {
    expect(autoCapacity(1024 * 1024)).toEqual({ maxConcurrentRuns: 20, maxRunningPreviews: 100 })
  })

  it('gives the memory of runs set lower by hand to previews', () => {
    expect(autoCapacity(7940, 1)).toEqual({ maxConcurrentRuns: 1, maxRunningPreviews: 8 })
  })

  it('gives every run set higher by hand a preview, even past what the memory fits', () => {
    expect(autoCapacity(7940, 4)).toEqual({ maxConcurrentRuns: 4, maxRunningPreviews: 4 })
  })

  it('always leaves room for every parallel run to have a preview', () => {
    for (let mb = 1024; mb <= 128 * 1024; mb += 512) {
      const { maxConcurrentRuns, maxRunningPreviews } = autoCapacity(mb)
      expect(maxRunningPreviews).toBeGreaterThanOrEqual(maxConcurrentRuns)
    }
  })
})
