import { createApp, defineEventHandler, toWebHandler, type EventHandler } from 'h3'
import { addMember, setPasswordHash, type MemberSummary } from '#server/stores/members'
import { startMemberSession } from '#server/utils/member-session'

export async function sessionCookie(member: MemberSummary): Promise<string> {
  const login = toWebHandler(createApp().use(async (event) => {
    await startMemberSession(event, member)
    return 'ok'
  }))
  const res = await login(new Request('http://knecht.test/login'))
  return res.headers.getSetCookie()[0]!.split(';')[0]!
}

let logins = 0

export async function signIn(options: { login?: string, isOwner?: boolean } = {}) {
  const member = addMember({ login: `member-${++logins}`, passwordHash: 'old', ...options })
  return { member, cookie: await sessionCookie(member) }
}

export async function revokedLogin(options: { isOwner?: boolean } = {}) {
  const login = await signIn(options)
  setPasswordHash(login.member.id, 'new')
  return login
}

export async function asMember(login: string, handler: EventHandler): Promise<EventHandler> {
  const { cookie } = await signIn({ login })
  return defineEventHandler((event) => {
    event.node.req.headers.cookie = cookie
    return handler(event)
  })
}
