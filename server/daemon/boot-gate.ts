import { readFile } from 'node:fs/promises'
import { untimed } from '#server/daemon/step-timeout'
import { operationSignal, showWaiting } from '#server/daemon/session-env'

// Measured on an 8 GiB VM: Craft boots peaked 0.7 to 1.4 GB above the memory they keep once up.
export const BOOT_RESERVE_MB = 2048
const RECHECK_MS = 5000

let booting = 0
const queue: object[] = []
const wakers = new Set<() => void>()

export async function availableMemoryMb(): Promise<number | null> {
  try {
    const match = /^MemAvailable:\s+(\d+) kB$/m.exec(await readFile('/proc/meminfo', 'utf8'))
    return match ? Math.floor(Number(match[1]) / 1024) : null
  }
  catch {
    return null
  }
}

// A boot that is already running has its peak still ahead, so free memory does not show it yet.
function admits(freeMb: number | null): boolean {
  return booting === 0 || freeMb === null || freeMb - booting * BOOT_RESERVE_MB >= BOOT_RESERVE_MB
}

export async function bootSlot(sessionId: number, log: (text: string) => void, signal?: AbortSignal): Promise<() => void> {
  const signals = [signal, operationSignal(sessionId)].filter(s => !!s)
  await untimed(() => acquire(sessionId, log, signals.length ? AbortSignal.any(signals) : undefined))
  let released = false
  return () => {
    if (released) return
    released = true
    booting--
    wake()
  }
}

export async function withBootSlot<T>(sessionId: number, log: (text: string) => void, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  const release = await bootSlot(sessionId, log, signal)
  try {
    return await fn()
  }
  finally {
    release()
  }
}

async function acquire(sessionId: number, log: (text: string) => void, signal: AbortSignal | undefined): Promise<void> {
  const turn = {}
  queue.push(turn)
  let waited = false
  let stopShowing = () => {}
  try {
    while (true) {
      signal?.throwIfAborted()
      const freeMb = await availableMemoryMb()
      if (queue[0] === turn && admits(freeMb)) {
        booting++
        if (waited) log(`▶ Enough memory is free again, booting\n`)
        return
      }
      if (!waited) {
        waited = true
        stopShowing = showWaiting(sessionId)
        log(`\n▶ Waiting for memory: ${gb(freeMb)} GB free, ${booting} ${booting === 1 ? 'preview is' : 'previews are'} booting\n`)
      }
      await nextCheck(signal)
    }
  }
  finally {
    stopShowing()
    queue.splice(queue.indexOf(turn), 1)
    wake()
  }
}

function nextCheck(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      wakers.delete(done)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, RECHECK_MS)
    wakers.add(done)
    signal?.addEventListener('abort', done, { once: true })
  })
}

function wake(): void {
  for (const waker of [...wakers]) waker()
}

function gb(mb: number | null): string {
  return mb === null ? '?' : (mb / 1024).toFixed(1)
}
