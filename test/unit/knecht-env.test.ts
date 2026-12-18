import { describe, expect, it, vi } from 'vitest'
import { sessionEnv } from '#server/utils/knecht-env'

describe('sessionEnv', () => {
  it('is empty without a base origin to point at', () => {
    vi.stubEnv('KNECHT_BASE_URL', '')
    vi.stubEnv('KNECHT_BASE_DOMAIN', '')
    try {
      expect(sessionEnv(7, ['demo.ddev.site'])).toEqual({})
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})
