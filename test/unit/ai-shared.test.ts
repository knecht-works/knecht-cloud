import { describe, expect, it } from 'vitest'
import { MODEL_NAME_RE, stripLegacyModelPrefix } from '#shared/utils/ai'

describe('MODEL_NAME_RE', () => {
  it('rejects anything that is not shell-safe', () => {
    for (const id of ['', ' claude', 'a b', 'a"b', 'a\'b', '$(id)', '`id`', 'a;b', 'a/', '/a']) {
      expect(id).not.toMatch(MODEL_NAME_RE)
    }
  })
})

describe('stripLegacyModelPrefix', () => {
  it('strips a known provider prefix', () => {
    expect(stripLegacyModelPrefix('anthropic/claude-sonnet-4-5')).toBe('claude-sonnet-4-5')
    expect(stripLegacyModelPrefix('opencode-go/grok-code')).toBe('grok-code')
  })

  it('strips only one level', () => {
    expect(stripLegacyModelPrefix('opencode/anthropic/claude-sonnet-4-5')).toBe('anthropic/claude-sonnet-4-5')
  })
})
