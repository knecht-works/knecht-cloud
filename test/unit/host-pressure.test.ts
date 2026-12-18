import { describe, expect, it } from 'vitest'
import { pressureLevel } from '#shared/utils/host-pressure'

describe('pressureLevel', () => {
  it.each([
    { used: 79, level: 'ok' },
    { used: 80, level: 'tight' },
    { used: 94, level: 'tight' },
    { used: 95, level: 'full' },
    { used: 100, level: 'full' },
  ])('calls $used % in use $level', ({ used, level }) => {
    expect(pressureLevel(used)).toBe(level)
  })

  it('does not hold a level the reading never reached', () => {
    expect(pressureLevel(77, 'ok')).toBe('ok')
    expect(pressureLevel(91, 'tight')).toBe('tight')
  })
})
