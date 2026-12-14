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

  it('keeps a level until the reading drops clearly below its threshold', () => {
    expect(pressureLevel(77, 'tight')).toBe('tight')
    expect(pressureLevel(74, 'tight')).toBe('ok')
    expect(pressureLevel(91, 'full')).toBe('full')
    expect(pressureLevel(89, 'full')).toBe('tight')
  })

  it('does not hold a level the reading never reached', () => {
    expect(pressureLevel(77, 'ok')).toBe('ok')
    expect(pressureLevel(91, 'tight')).toBe('tight')
  })
})
