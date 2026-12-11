import { describe, expect, it } from 'vitest'
import { canSteerPrompt } from '#shared/utils/followup'

describe('canSteerPrompt', () => {
  it('allows plain prompts and /pr when nothing blocks steering', () => {
    expect(canSteerPrompt({ prompt: 'focus on the tests' })).toBe(true)
    expect(canSteerPrompt({ prompt: '/pr' })).toBe(true)
  })

  it('rejects empty prompts, attachments, /clear, /compact, and registered custom /commands', () => {
    expect(canSteerPrompt({ prompt: '   ' })).toBe(false)
    expect(canSteerPrompt({ prompt: 'see image', hasAttachments: true })).toBe(false)
    expect(canSteerPrompt({ prompt: '/clear' })).toBe(false)
    expect(canSteerPrompt({ prompt: '/compact' })).toBe(false)
    expect(canSteerPrompt({ prompt: '/review src/a.ts', customCommandNames: ['review'] })).toBe(false)
    expect(canSteerPrompt({ prompt: '/unknown arg', customCommandNames: ['review'] })).toBe(true)
    expect(canSteerPrompt({ prompt: 'redo it with /changelog', skillNames: ['changelog'] })).toBe(false)
    expect(canSteerPrompt({ prompt: 'look in /var/www', skillNames: ['changelog'] })).toBe(true)
  })

  it('rejects steering when the selected model differs from the running turn model', () => {
    // Default running, user picked an override.
    expect(canSteerPrompt({
      prompt: 'try opus',
      requestedModel: 'claude-opus-4-6',
      runningModel: null,
      defaultModel: 'claude-sonnet-4-5',
    })).toBe(false)

    // Override running, user switched back to default.
    expect(canSteerPrompt({
      prompt: 'back to default',
      requestedModel: null,
      runningModel: 'claude-opus-4-6',
      defaultModel: 'claude-sonnet-4-5',
    })).toBe(false)

    // Override running, same override selected.
    expect(canSteerPrompt({
      prompt: 'keep going',
      requestedModel: 'claude-opus-4-6',
      runningModel: 'claude-opus-4-6',
      defaultModel: 'claude-sonnet-4-5',
    })).toBe(true)

    // Explicit model matches project default.
    expect(canSteerPrompt({
      prompt: 'keep going',
      requestedModel: 'claude-sonnet-4-5',
      runningModel: null,
      defaultModel: 'claude-sonnet-4-5',
    })).toBe(true)
  })
})
