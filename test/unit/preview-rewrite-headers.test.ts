import { describe, expect, it } from 'vitest'
import { rewriteModeRequestHeaders, withoutDdevDomain, withoutSecureFlag } from '#server/utils/preview-proxy'

const mappings = [{ host: 'site.ddev.site', previewHost: '7.preview.lvh.me:3333' }]

describe('rewriteModeRequestHeaders', () => {
  it('maps Origin and Referer from the preview origin to the site host', () => {
    const headers = rewriteModeRequestHeaders({
      origin: 'http://7.preview.lvh.me:3333',
      referer: 'http://7.preview.lvh.me:3333/wp/wp-login.php',
    }, 'site.ddev.site', mappings, 'http:')
    expect(headers.origin).toBe('http://site.ddev.site')
    expect(headers.referer).toBe('http://site.ddev.site/wp/wp-login.php')
  })
})

describe('withoutDdevDomain', () => {
  it.each([
    ['CraftSessionId=a; path=/; domain=craftcms.ddev.site; HttpOnly', 'CraftSessionId=a; path=/; HttpOnly'],
    ['sid=1; Domain=.shop.ddev.site', 'sid=1'],
  ])('lets the preview host keep %j', (cookie, kept) => {
    expect(withoutDdevDomain([cookie])).toEqual([kept])
  })

  it.each(['sid=1; path=/', 'sid=1; domain=example.com', 'sid=1; domain=notddev.site', 'sid=1; domain=ddev.site.example.com', 'to=domain=shop.ddev.site; path=/'])('leaves %j alone', (cookie) => {
    expect(withoutDdevDomain([cookie])).toEqual([cookie])
  })

  it('does not let the removal of an old cookie take the new one along', () => {
    const cookies = ['sid=new; path=/', 'sid=; path=/; domain=.shop.ddev.site; Max-Age=0']
    expect(withoutDdevDomain(cookies)).toEqual(cookies)
    expect(withoutDdevDomain([...cookies, 'csrf=1; domain=.shop.ddev.site'])).toEqual([...cookies, 'csrf=1'])
  })
})

describe('withoutSecureFlag', () => {
  it('drops the Secure attribute and keeps the rest of the cookie', () => {
    expect(withoutSecureFlag('wordpress_test_cookie=WP%20Cookie%20check; path=/; secure; HttpOnly')).toBe('wordpress_test_cookie=WP%20Cookie%20check; path=/; HttpOnly')
    expect(withoutSecureFlag('sid=1; Path=/; Secure')).toBe('sid=1; Path=/')
  })

  it('leaves a cookie alone whose value merely contains the word', () => {
    expect(withoutSecureFlag('mode=secure; path=/')).toBe('mode=secure; path=/')
  })
})
