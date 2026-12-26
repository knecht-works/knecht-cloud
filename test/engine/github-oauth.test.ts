import { afterAll, describe, expect, it, vi } from 'vitest'
import { createApp, toWebHandler } from 'h3'
import '../helpers/routes'
import { revokedLogin, signIn } from '../helpers/login'
import { listIdentities } from '#server/stores/members'

vi.mock('#server/utils/github-credentials', () => ({
  githubAppCredentials: () => ({ clientId: 'client', clientSecret: 'secret' }),
}))
vi.stubEnv('NODE_ENV', 'production')
const exchangeCode = vi.fn(async (_url: string): Promise<object> => ({}))
Object.assign(globalThis, { $fetch: exchangeCode })
const handler = (await import('#server/routes/auth/github.get')).default
const send = toWebHandler(createApp().use('/auth/github', handler))
const get = (path: string, cookie?: string) => send(new Request(`https://knecht.example${path}`, { headers: cookie ? { cookie } : {} }))

afterAll(() => {
  vi.unstubAllEnvs()
})

describe('GitHub OAuth flow cookies', () => {
  it('are __Host- cookies, which a preview subdomain cannot set', async () => {
    const res = await get('/auth/github?link=1')
    const cookies = res.headers.getSetCookie()
    expect(cookies.map(c => c.split('=')[0])).toEqual(['__Host-knecht-oauth-state', '__Host-knecht-link'])
    for (const cookie of cookies) {
      expect(cookie).toMatch(/; Secure/)
      expect(cookie).toMatch(/; Path=\//)
      expect(cookie).not.toMatch(/Domain=/i)
    }
  })

  it('ignore a state planted under the plain names', async () => {
    const res = await get('/auth/github?code=attacker&state=planted', 'knecht-oauth-state=planted; knecht-link=link')
    expect(res.headers.get('location')).toBe('/login?error=oauth')
    expect(exchangeCode).not.toHaveBeenCalled()
  })
})

describe('linking a GitHub account', () => {
  const link = (cookie: string) => get('/auth/github?code=c&state=s', `__Host-knecht-oauth-state=s; __Host-knecht-link=link; ${cookie}`)
  const linked = (memberId: number) => listIdentities(memberId).map(i => i.username)

  it('needs a login that still counts: one from before a password change could otherwise sign in for good', async () => {
    exchangeCode.mockImplementation(async url => url.includes('access_token') ? { access_token: 't' } : { id: 4711, login: 'someone', name: null, avatar_url: '' })

    const revoked = await revokedLogin()
    expect((await link(revoked.cookie)).headers.get('location')).toBe('/login')
    expect(linked(revoked.member.id)).toEqual([])

    const current = await signIn()
    expect((await link(current.cookie)).headers.get('location')).toBe('/settings?github=linked')
    expect(linked(current.member.id)).toEqual(['someone'])
  })
})
