import { describe, expect, it } from 'vitest'
import { makeProject, makeSession } from '../helpers/db'

const { envOperation, inMailbox } = await import('#server/daemon/session-env')

function session() {
  return makeSession(makeProject()).id
}

function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

describe('session mailbox', () => {
  it('runs the operations of one session one after another', async () => {
    const id = session()
    const events: string[] = []
    const first = gate()
    const a = inMailbox(id, 'booting', async () => {
      events.push('boot start')
      await first.opened
      events.push('boot end')
    })
    const b = inMailbox(id, 'stopping', async () => {
      events.push('stop')
    })
    await Promise.resolve()
    expect(envOperation(id)).toBe('booting')
    first.open()
    await Promise.all([a, b])
    expect(events).toEqual(['boot start', 'boot end', 'stop'])
    expect(envOperation(id)).toBeNull()
  })

  it('runs different sessions side by side', async () => {
    const busy = session()
    const other = session()
    const held = gate()
    const a = inMailbox(busy, 'booting', () => held.opened)
    await inMailbox(other, 'stopping', async () => {})
    expect(envOperation(busy)).toBe('booting')
    held.open()
    await a
  })

  it('holds back a call from inside an operation until that operation finished', async () => {
    const id = session()
    const events: string[] = []
    let inner: Promise<void> | undefined
    await inMailbox(id, 'booting', async () => {
      inner = inMailbox(id, 'stopping', async () => {
        events.push('stop')
      })
      await Promise.resolve()
      events.push('boot end')
    })
    await inner
    expect(events).toEqual(['boot end', 'stop'])
  })
})
