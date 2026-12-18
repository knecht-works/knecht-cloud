import { afterEach, describe, expect, it, vi } from 'vitest'
import { availableUpdate, clearVersionCache, isNewerVersion } from '#server/utils/version'

describe('isNewerVersion', () => {
  it('never offers updates to non-release builds', () => {
    expect(isNewerVersion('v0.3.0', 'dev')).toBe(false)
    expect(isNewerVersion('dev', 'v0.2.0')).toBe(false)
  })
})

describe('release list', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    clearVersionCache()
  })

  function stubReleases(releases: { tag_name: string, draft?: boolean }[]) {
    vi.stubGlobal('$fetch', async () => releases)
  }

  it('offers the semver-highest newer release', async () => {
    vi.stubEnv('KNECHT_VERSION', 'v0.2.0')
    stubReleases([{ tag_name: 'v0.2.1' }, { tag_name: 'v0.3.0-rc.2' }, { tag_name: 'v0.3.0-rc.1' }, { tag_name: 'v0.2.5' }])
    expect(await availableUpdate()).toBe('v0.2.5')
    expect(await availableUpdate(true)).toBe('v0.3.0-rc.2')
  })
})
