import { describe, expect, it } from 'vitest'
import { withoutKnechtCookies } from '#server/utils/cookies'
import { isForeignOrigin } from '#server/utils/origin'

describe('isForeignOrigin', () => {
  it('accepts the dashboard itself and requests without an Origin', () => {
    expect(isForeignOrigin('https://knecht.example', 'knecht.example')).toBe(false)
    expect(isForeignOrigin('http://lvh.me:3333', 'lvh.me:3333')).toBe(false)
    expect(isForeignOrigin(undefined, 'knecht.example')).toBe(false)
  })

  it('refuses a preview of the same site, another site and an opaque origin', () => {
    expect(isForeignOrigin('https://115.preview.knecht.example', 'knecht.example')).toBe(true)
    expect(isForeignOrigin('https://evil.example', 'knecht.example')).toBe(true)
    expect(isForeignOrigin('null', 'knecht.example')).toBe(true)
  })
})

describe('withoutKnechtCookies', () => {
  it('drops only the cookies of Knecht', () => {
    expect(withoutKnechtCookies('CraftSessionId=a; nuxt-session=secret; theme=dark')).toBe('CraftSessionId=a; theme=dark')
    expect(withoutKnechtCookies('nuxt-session=secret')).toBeUndefined()
    expect(withoutKnechtCookies(undefined)).toBeUndefined()
    expect(withoutKnechtCookies('knecht-share-7=token; knecht-agent-12=token; knecht-redirect=url; theme=dark')).toBe('theme=dark')
  })

  it('leaves a project its own cookies that only look like them', () => {
    const own = 'knecht-theme=dark; knecht-sidebar-collapsed=true; knecht-share-button=1; knecht-redirects=2; my-nuxt-session=3'
    expect(withoutKnechtCookies(own)).toBe(own)
  })
})
