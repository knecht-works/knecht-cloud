import { describe, expect, it } from 'vitest'
import { canSteerPrompt, checkAttachments, MAX_ATTACHMENTS, MAX_ATTACHMENTS_BYTES } from '#shared/utils/followup'

describe('canSteerPrompt', () => {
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

describe('checkAttachments', () => {
  it('allows up to 10 files and 100 MB in total, and explains why larger selections are blocked', () => {
    expect(checkAttachments([])).toBeNull()
    expect(checkAttachments(Array.from({ length: MAX_ATTACHMENTS }, () => ({ size: MAX_ATTACHMENTS_BYTES / MAX_ATTACHMENTS })))).toBeNull()
    expect(checkAttachments(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => ({ size: 1 })))).toEqual({
      statusCode: 400,
      message: expect.stringContaining('At most 10 files'),
    })
    expect(checkAttachments([{ size: MAX_ATTACHMENTS_BYTES + 1 }])).toEqual({
      statusCode: 413,
      message: expect.stringContaining('At most 100 MB'),
    })
  })
})
