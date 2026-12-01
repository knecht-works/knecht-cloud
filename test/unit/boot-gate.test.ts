import { afterEach, describe, expect, it, vi } from 'vitest'

let meminfo: string | null = null
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: async (path: string, ...rest: unknown[]) => {
    if (path !== '/proc/meminfo') return (await importOriginal<typeof import('node:fs/promises')>()).readFile(path, ...rest as [])
    if (meminfo === null) throw new Error('ENOENT')
    return meminfo
  },
}))

const labels = vi.hoisted(() => [] as (string | null)[])
vi.mock('#server/stores/sessions', () => ({
  getSessionRow: () => ({ id: 1 }),
  updateSession: (_id: number, patch: { envOperation?: string | null }) => {
    if ('envOperation' in patch) labels.push(patch.envOperation ?? null)
  },
}))

const { BOOT_RESERVE_MB, bootSlot } = await import('#server/daemon/boot-gate')
const { stepTimeout } = await import('#server/daemon/step-timeout')
const { cancelOperation, envOperation, inMailbox } = await import('#server/daemon/session-env')

function freeMb(mb: number): void {
  meminfo = `MemTotal:        8000000 kB\nMemFree:          100000 kB\nMemAvailable:    ${mb * 1024} kB\n`
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20))

let nextSession = 100
function track(log: string[] = [], signal?: AbortSignal, sessionId = nextSession++) {
  const state = { release: null as null | (() => void), error: null as unknown }
  const promise = bootSlot(sessionId, text => log.push(text), signal).then(
    (release) => {
      state.release = release
    },
    (e) => {
      state.error = e
    },
  )
  return Object.assign(state, { promise })
}

afterEach(() => {
  vi.useRealTimers()
  meminfo = null
})

describe('bootSlot', () => {
  it('lets boots run side by side while enough memory stays free for each', async () => {
    freeMb(3 * BOOT_RESERVE_MB)
    const a = track()
    const b = track()
    const c = track()
    await flush()
    expect(a.release).toBeTypeOf('function')
    expect(b.release).toBeTypeOf('function')
    expect(c.release).toBeTypeOf('function')
    a.release!()
    b.release!()
    c.release!()
  })

  it('holds a boot back while the running boots leave too little memory, and lets it go once one finishes', async () => {
    freeMb(2 * BOOT_RESERVE_MB)
    const log: string[] = []
    const a = track()
    const b = track()
    await flush()
    expect(a.release && b.release).toBeTypeOf('function')
    const c = track(log)
    await flush()
    expect(c.release).toBeNull()
    expect(log.join('')).toContain('Waiting for memory: 4.0 GB free, 2 previews are booting')
    a.release!()
    await flush()
    expect(c.release).toBeTypeOf('function')
    expect(log.join('')).toContain('Enough memory is free again')
    b.release!()
    c.release!()
  })

  it('always lets one boot run, however little memory is free', async () => {
    freeMb(300)
    const a = track()
    await flush()
    expect(a.release).toBeTypeOf('function')
    const b = track()
    await flush()
    expect(b.release).toBeNull()
    a.release!()
    await flush()
    expect(b.release).toBeTypeOf('function')
    b.release!()
  })

  it('lets waiting boots go in the order they came', async () => {
    freeMb(300)
    const order: string[] = []
    const a = track()
    await flush()
    const b = track()
    const c = track()
    void b.promise.then(() => order.push('b'))
    void c.promise.then(() => order.push('c'))
    await flush()
    a.release!()
    await flush()
    expect(order).toEqual(['b'])
    b.release!()
    await flush()
    expect(order).toEqual(['b', 'c'])
    c.release!()
  })

  it('rechecks the memory on its own while it waits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    freeMb(300)
    const a = track()
    await vi.advanceTimersByTimeAsync(10)
    const b = track()
    await vi.advanceTimersByTimeAsync(10)
    expect(b.release).toBeNull()
    freeMb(3 * BOOT_RESERVE_MB)
    await vi.advanceTimersByTimeAsync(5000)
    expect(b.release).toBeTypeOf('function')
    a.release!()
    b.release!()
  })

  it('leaves the queue when the boot is cancelled while it waits', async () => {
    freeMb(300)
    const a = track()
    await flush()
    const cancel = new AbortController()
    const b = track([], cancel.signal)
    const c = track()
    await flush()
    cancel.abort(new Error('cancelled'))
    await flush()
    expect(b.error).toBeInstanceOf(Error)
    a.release!()
    await flush()
    expect(c.release).toBeTypeOf('function')
    c.release!()
  })

  it('lets every boot through when the free memory cannot be read', async () => {
    const a = track()
    const b = track()
    await flush()
    expect(a.release && b.release).toBeTypeOf('function')
    a.release!()
    b.release!()
  })
})

describe('the waiting label', () => {
  it('shows while the boot waits and gives the label back to the operation once it boots', async () => {
    freeMb(300)
    const a = track()
    await flush()
    let release: (() => void) | null = null
    const restore = inMailbox(7, 'restoring', async () => {
      release = await bootSlot(7, () => {})
      expect(envOperation(7)).toBe('restoring')
      release()
    })
    await flush()
    expect(envOperation(7)).toBe('waiting')
    a.release!()
    await restore
    expect(release).toBeTypeOf('function')
    expect(envOperation(7)).toBeNull()
  })

  it('can be cancelled while it waits, and stays stopping until the operation ends', async () => {
    freeMb(300)
    const a = track()
    await flush()
    const boot = inMailbox(8, 'booting', () => bootSlot(8, () => {}))
    void boot.catch(() => {})
    await flush()
    expect(envOperation(8)).toBe('waiting')
    labels.length = 0
    expect(cancelOperation(8)).toBe(true)
    await expect(boot).rejects.toThrow('cancelled')
    expect(labels).toEqual(['stopping', null])
    a.release!()
  })

  it('leaves work without a label of its own unlabelled, so a restart meanwhile does not stop the session', async () => {
    freeMb(300)
    const a = track()
    await flush()
    labels.length = 0
    let release: (() => void) | null = null
    const reconcile = inMailbox(9, null, async () => {
      release = await bootSlot(9, () => {})
      release()
    })
    await flush()
    expect(envOperation(9)).toBeNull()
    expect(cancelOperation(9)).toBe(false)
    a.release!()
    await reconcile
    expect(labels).toEqual([])
  })
})

describe('stepTimeout', () => {
  it('does not count the wait for a boot slot against the step', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    freeMb(300)
    const a = track()
    await vi.advanceTimersByTimeAsync(10)

    const timeout = stepTimeout(60)
    let slot: (() => void) | null = null
    void timeout.run(async () => {
      slot = await bootSlot(nextSession++, () => {})
    })
    await vi.advanceTimersByTimeAsync(90_000)
    expect(timeout.signal.aborted).toBe(false)

    a.release!()
    await vi.advanceTimersByTimeAsync(10)
    expect(slot).toBeTypeOf('function')
    await vi.advanceTimersByTimeAsync(59_000)
    expect(timeout.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(timeout.signal.aborted).toBe(true)
    expect(timeout.signal.reason).toMatchObject({ name: 'TimeoutError' })
    slot!()
    timeout.clear()
  })
})
