import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { assertSessionPassword } = await import('#server/utils/crypto')

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('session password check', () => {
  it('refuses to start with the placeholder from .env.example', () => {
    const placeholder = readFileSync('.env.example', 'utf8').match(/^NUXT_SESSION_PASSWORD=(.*)$/m)![1]!
    vi.stubEnv('NUXT_SESSION_PASSWORD', placeholder)
    expect(assertSessionPassword).toThrow(/still the placeholder/)
  })

  it('starts with a real password', () => {
    vi.stubEnv('NUXT_SESSION_PASSWORD', 'a'.repeat(64))
    expect(assertSessionPassword).not.toThrow()
  })
})
