import { beforeEach } from 'vitest'

const fakes = new Set<{ reset: () => void }>()

export function registerFake<T extends { reset: () => void }>(fake: T): T {
  fakes.add(fake)
  return fake
}

export function resetFakesBeforeEachTest(): void {
  beforeEach(() => {
    for (const fake of fakes) fake.reset()
  })
}

export function notFaked(name: string): never {
  throw new Error(`${name} has no fake yet: add one in test/helpers/fakes`)
}
