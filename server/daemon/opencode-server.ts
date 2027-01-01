import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { SandboxProcess } from '#server/daemon/sandbox-process'
import { ModelListResponseSchema } from '#server/daemon/opencode-protocol'
import { tryParseJson } from '#server/utils/json'

const STDERR_TAIL = 4 * 1024
// Long enough to read an answer and type the next message. A run closes its server itself when it ends.
const IDLE_TTL_MS = process.env.VITEST ? 2_000 : 5 * 60_000
const RECONNECT_DELAYS_MS = [200, 500, 1_000]

// Only the type is checked here: every event counts as a sign of life, whatever else it carries.
const ServerEventSchema = z.looseObject({ type: z.string() })
export type ServerEvent = z.infer<typeof ServerEventSchema>

const ServerUrlSchema = z.looseObject({ url: z.string().min(1) })
const ErrorBodySchema = z.looseObject({ message: z.unknown().optional() })

export interface ServerEventListener {
  onEvent: (event: ServerEvent) => void
  onReconnect: () => void
  onDisconnect: (err: Error) => void
}

export interface OpencodeServerHandle {
  readonly baseUrl: string
  readonly password: string
  readonly authHeader: string
  readonly fingerprint: string
  readonly modelLimits: Map<string, number>
  loadModelLimits: () => Promise<void>
  readonly exited: Promise<number>
  readonly exitCode: number | null
  readonly stderr: string
  readonly alive: boolean
  readonly reused: boolean
  exitError: () => Error
  untilExit: <T>(p: Promise<T>) => Promise<T>
  request: (method: string, path: string, body?: unknown) => Promise<unknown>
  ensureEvents: () => Promise<void>
  setEventListener: (listener: ServerEventListener | null) => void
  kill: () => void
  release: () => void
  destroy: () => Promise<void>
}

export interface AcquireOpencodeServerOptions {
  /** Knecht session ID */
  poolKey: number
  /** What a running process cannot change (container, host, env): a new fingerprint rotates the server. */
  fingerprint: string
  /** Config files on disk: a warm server reloads them when this changes. */
  configHash: string
  spawn: (password: string) => SandboxProcess
  host: string
  cwd: string
}

export interface ActiveSteerTarget {
  model?: string | null
  defaultModel?: string | null
  steer: (text: string, requestedBy?: string | null) => Promise<void>
}

interface PooledEntry {
  handle: ManagedServer
  borrowers: number
  idleTimer?: ReturnType<typeof setTimeout>
}

const pool = new Map<number, PooledEntry>()
const steerTargets = new Map<number, ActiveSteerTarget>()

export function registerSteerTarget(sessionId: number, target: ActiveSteerTarget): () => void {
  steerTargets.set(sessionId, target)
  return () => {
    if (steerTargets.get(sessionId) === target) steerTargets.delete(sessionId)
  }
}

export function activeSteerTarget(sessionId: number): { model: string | null, defaultModel: string | null } | null {
  const target = steerTargets.get(sessionId)
  if (!target) return null
  return { model: target.model ?? null, defaultModel: target.defaultModel ?? null }
}

export async function steerActiveSession(sessionId: number, text: string, requestedBy?: string | null): Promise<boolean> {
  const target = steerTargets.get(sessionId)
  if (!target) return false
  try {
    await target.steer(text, requestedBy)
    return true
  }
  catch (err) {
    console.warn(`[opencode] steer failed for session ${sessionId}:`, err instanceof Error ? err.message : err)
    return false
  }
}

export function hasWarmOpencodeServer(poolKey: number, fingerprint: string): boolean {
  const entry = pool.get(poolKey)
  return Boolean(entry && entry.handle.alive && entry.handle.fingerprint === fingerprint)
}

export async function closeSessionOpencodeServer(sessionId: number): Promise<void> {
  const entry = pool.get(sessionId)
  if (!entry) return
  pool.delete(sessionId)
  if (entry.idleTimer) clearTimeout(entry.idleTimer)
  await entry.handle.destroy()
}

export async function closeAllOpencodeServers(): Promise<void> {
  const entries = [...pool.values()]
  pool.clear()
  await Promise.all(entries.map((entry) => {
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    return entry.handle.destroy()
  }))
}

export async function acquireOpencodeServer(opts: AcquireOpencodeServerOptions): Promise<OpencodeServerHandle> {
  const existing = pool.get(opts.poolKey)
  if (existing) {
    const reloadable = existing.borrowers === 0 || existing.handle.configHash === opts.configHash
    if (existing.handle.alive && existing.handle.fingerprint === opts.fingerprint && reloadable) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer)
        existing.idleTimer = undefined
      }
      existing.borrowers++
      try {
        await existing.handle.ensureEvents()
        await existing.handle.useConfig(opts.configHash)
        return existing.handle.borrow(true, () => releaseEntry(opts.poolKey, existing))
      }
      catch {
        existing.borrowers--
        if (pool.get(opts.poolKey) === existing) pool.delete(opts.poolKey)
        if (existing.borrowers === 0) await existing.handle.destroy()
      }
    }
    else {
      pool.delete(opts.poolKey)
      if (existing.idleTimer) clearTimeout(existing.idleTimer)
      if (existing.borrowers === 0) await existing.handle.destroy()
    }
  }

  const password = randomBytes(24).toString('hex')
  const proc = opts.spawn(password)
  const server = new ManagedServer(proc, password, opts.host, opts.cwd, opts.fingerprint, opts.configHash)

  try {
    await server.start()
  }
  catch (e) {
    await server.destroy()
    throw e
  }

  const entry: PooledEntry = { handle: server, borrowers: 1 }
  pool.set(opts.poolKey, entry)
  void server.exited.then(() => {
    if (pool.get(opts.poolKey) === entry) {
      pool.delete(opts.poolKey)
      if (entry.idleTimer) clearTimeout(entry.idleTimer)
    }
  })

  return server.borrow(false, () => releaseEntry(opts.poolKey, entry))
}

function releaseEntry(poolKey: number, entry: PooledEntry): void {
  entry.borrowers = Math.max(0, entry.borrowers - 1)
  if (!entry.handle.alive || pool.get(poolKey) !== entry) {
    if (entry.borrowers === 0) void entry.handle.destroy()
    return
  }
  if (entry.borrowers > 0) return
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = undefined
    if (entry.borrowers === 0 && pool.get(poolKey) === entry) {
      pool.delete(poolKey)
      void entry.handle.destroy()
    }
  }, IDLE_TTL_MS)
  entry.idleTimer.unref()
}

class ManagedServer {
  baseUrl = ''
  readonly authHeader: string
  readonly modelLimits = new Map<string, number>()
  private modelLimitsLoading: Promise<void> | null = null
  stderr = ''
  exitCode: number | null = null
  readonly exited: Promise<number>
  private readonly exitRejection: Promise<never>
  private closing = false
  private sseAbort: AbortController | null = null
  private sseConnected = false
  private sseConnecting: Promise<void> | null = null
  private listener: ServerEventListener | null = null

  constructor(
    private readonly proc: SandboxProcess,
    readonly password: string,
    private readonly host: string,
    private readonly cwd: string,
    readonly fingerprint: string,
    public configHash: string,
  ) {
    this.authHeader = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_TAIL)
    })
    this.exited = proc.exited.then((code) => {
      this.exitCode = code
      return code
    })
    this.exitRejection = this.exited.then(() => {
      throw this.exitError()
    })
    // Prevent unhandled rejection when no turn is actively racing against exitRejection.
    this.exitRejection.catch(() => {})
  }

  get alive(): boolean {
    return !this.closing && this.exitCode === null
  }

  exitError = (): Error => {
    return new Error(`agent exited with code ${this.exitCode}${this.stderr.trim() ? `: ${this.stderr.trim()}` : ''}`)
  }

  // The HTTP/SSE socket notices the closed process before the exit code arrives; the exit is the better message.
  untilExit = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await Promise.race([p, this.exitRejection])
    }
    catch (e) {
      await Promise.race([this.exited, new Promise(resolve => setTimeout(resolve, 200))])
      throw this.exitCode === null ? e : this.exitError()
    }
  }

  async start(): Promise<void> {
    this.baseUrl = await this.untilExit(readServerUrl(this.proc.stdout, this.host))
    await this.untilExit(this.ensureEvents())
    void this.loadModelLimits()
  }

  // opencode answers once everything is rebuilt; its own file watcher picks changes up too late for a prompt sent right away.
  async useConfig(configHash: string): Promise<void> {
    if (configHash === this.configHash) return
    await this.request('POST', '/api/location/reload')
    this.configHash = configHash
    this.modelLimits.clear()
    void this.loadModelLimits()
  }

  // opencode loads its providers lazily: right after start the model list is empty, so retry until it is not.
  loadModelLimits = (): Promise<void> => {
    if (this.modelLimits.size) return Promise.resolve()
    this.modelLimitsLoading ??= this.fetchModelLimits().finally(() => {
      this.modelLimitsLoading = null
    })
    return this.modelLimitsLoading
  }

  private async fetchModelLimits(): Promise<void> {
    try {
      const raw = await this.request('GET', `/api/model?directory=${encodeURIComponent(this.cwd)}`)
      const parsed = ModelListResponseSchema.safeParse(raw)
      if (!parsed.success) return
      for (const m of parsed.data.data ?? []) {
        if (m.providerID && m.id && typeof m.limit?.context === 'number' && m.limit.context > 0) {
          this.modelLimits.set(`${m.providerID}/${m.id}`, m.limit.context)
        }
      }
    }
    catch {
      // Non-fatal: usage still reports measured tokens or falls back to context/usage endpoint.
    }
  }

  request = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: this.authHeader,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (res.status === 204) return undefined
    const text = await res.text()
    if (!res.ok) {
      const error = tryParseJson(text, ErrorBodySchema)
      if (!error) throw new Error(text.trim() || `HTTP ${res.status}`)
      throw new Error(typeof error.message === 'string' && error.message ? error.message : `HTTP ${res.status}`)
    }
    const answer: unknown = text ? JSON.parse(text) : undefined
    return answer
  }

  setEventListener = (listener: ServerEventListener | null): void => {
    this.listener = listener
  }

  ensureEvents = async (): Promise<void> => {
    if (this.sseConnected) return
    if (this.sseConnecting) return this.sseConnecting
    const connecting = this.openEventStream()
    this.sseConnecting = connecting
    try {
      await connecting
    }
    finally {
      if (this.sseConnecting === connecting) this.sseConnecting = null
    }
  }

  private async openEventStream(): Promise<void> {
    this.sseAbort?.abort()
    const abort = new AbortController()
    this.sseAbort = abort
    const res = await fetch(`${this.baseUrl}/api/event`, {
      headers: { Authorization: this.authHeader, Accept: 'text/event-stream' },
      signal: abort.signal,
    })
    if (!res.ok || !res.body) {
      throw new Error(`Could not subscribe to opencode event stream (HTTP ${res.status})`)
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()

    let connected = false
    let resolveConnected!: () => void
    let rejectConnected!: (err: Error) => void
    const ready = new Promise<void>((resolve, reject) => {
      resolveConnected = resolve
      rejectConnected = reject
    })

    const pump = async () => {
      let buffer = ''
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let match: RegExpExecArray | null
          while ((match = /\r?\n\r?\n/.exec(buffer)) !== null) {
            const frame = buffer.slice(0, match.index)
            buffer = buffer.slice(match.index + match[0].length)
            const lines = frame.split(/\r?\n/)
            const dataLines = lines
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).replace(/^ /, ''))
            if (!dataLines.length) {
              // opencode serve sends SSE comment frames (": heartbeat\n\n") every 15s; surface them so liveness timers reset.
              if (lines.some(line => line.startsWith(':'))) {
                this.listener?.onEvent({ type: 'server.heartbeat' })
              }
              continue
            }
            const event = tryParseJson(dataLines.join('\n'), ServerEventSchema)
            if (!event) continue
            if (event.type === 'server.connected') {
              if (!connected) {
                connected = true
                this.sseConnected = true
                resolveConnected()
              }
              continue
            }
            this.listener?.onEvent(event)
          }
        }
        const err = new Error('opencode event stream closed unexpectedly')
        this.sseConnected = false
        if (!connected) rejectConnected(err)
        else void this.handleStreamDrop(err)
      }
      catch (e) {
        this.sseConnected = false
        if (abort.signal.aborted || this.closing) return
        const err = e instanceof Error ? e : new Error(String(e))
        if (!connected) rejectConnected(err)
        else void this.handleStreamDrop(err)
      }
    }

    void pump()
    return ready
  }

  private async handleStreamDrop(err: Error): Promise<void> {
    if (this.closing || this.exitCode !== null) {
      this.listener?.onDisconnect(err)
      return
    }
    // Idle between turns: leave disconnected until the next borrow calls ensureEvents().
    if (!this.listener) return

    for (const delayMs of RECONNECT_DELAYS_MS) {
      await new Promise(resolve => setTimeout(resolve, delayMs))
      if (this.closing || this.exitCode !== null) {
        this.listener?.onDisconnect(err)
        return
      }
      if (!this.listener) return
      try {
        await this.ensureEvents()
        this.listener?.onReconnect()
        return
      }
      catch {
        // Try next backoff step.
      }
    }
    this.listener?.onDisconnect(err)
  }

  kill = (): void => {
    this.proc.kill()
  }

  destroy = async (): Promise<void> => {
    this.closing = true
    this.sseConnected = false
    this.listener = null
    this.sseAbort?.abort()
    try {
      this.proc.stdin.end()
    }
    catch {
      // Stdin may already be closed.
    }
    // Let `opencode serve --stdio` observe EOF and reap child MCP/browser processes before killing `docker exec`.
    const graceMs = process.env.VITEST ? 200 : 2_000
    let timer: ReturnType<typeof setTimeout> | undefined
    const exited = await Promise.race([
      this.exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), graceMs)
      }),
    ])
    if (timer) clearTimeout(timer)
    if (!exited) {
      this.proc.kill()
      await this.exited
    }
  }

  borrow(reused: boolean, onRelease: () => void): OpencodeServerHandle {
    let released = false
    const getSelf = () => this
    return {
      baseUrl: this.baseUrl,
      password: this.password,
      authHeader: this.authHeader,
      fingerprint: this.fingerprint,
      modelLimits: this.modelLimits,
      loadModelLimits: this.loadModelLimits,
      exited: this.exited,
      get exitCode() { return getSelf().exitCode },
      get stderr() { return getSelf().stderr },
      get alive() { return getSelf().alive },
      reused,
      exitError: this.exitError,
      untilExit: this.untilExit,
      request: this.request,
      ensureEvents: this.ensureEvents,
      setEventListener: this.setEventListener,
      kill: this.kill,
      release: () => {
        if (released) return
        released = true
        this.listener = null
        onRelease()
      },
      destroy: this.destroy,
    }
  }
}

function readServerUrl(stdout: NodeJS.ReadableStream, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const cleanup = () => {
      stdout.off('data', onData)
      stdout.off('end', onEnd)
      stdout.off('error', onError)
    }
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let nl: number
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        // Other startup output comes before the handshake line.
        const announced = tryParseJson(line, ServerUrlSchema)
        if (!announced || !URL.canParse(announced.url)) continue
        const url = new URL(announced.url)
        url.hostname = host
        cleanup()
        resolve(url.origin)
        return
      }
    }
    const onEnd = () => {
      cleanup()
      reject(new Error('opencode server closed stdout before announcing its URL'))
    }
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    stdout.on('data', onData)
    stdout.on('end', onEnd)
    stdout.on('error', onError)
  })
}
