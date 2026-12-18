import { expect } from 'vitest'

// Only the relative order of `expected` counts: anything else may run before, between or after.
export function expectInOrder(seen: readonly string[], expected: readonly string[]): void {
  let next = 0
  for (const item of seen) {
    if (item === expected[next]) next++
  }
  expect(next, `expected ${JSON.stringify(expected)} in this order within ${JSON.stringify(seen)}`).toBe(expected.length)
}
