import type * as Sandbox from '#server/daemon/sandbox'
import { notFaked, registerFake } from './registry'

type Pure = 'WEB_PROJECT_DIR' | 'KNECHT_CONFIG_FILE' | 'SHARED_WEB_IMAGE_REPO' | 'DDEV_ENV' | 'STOP_TAGGED_SCRIPT' | 'webContainerName' | 'serviceContainerName' | 'runTag' | 'parseExposeEnv' | 'intactSince' | 'holdStartsFor' | 'toolsChangedAt' | 'stackWebImage' | 'SANDBOX_BINARIES'

export type SandboxEvent
  = | { op: 'start' | 'stop' | 'remove' | 'forget-preview' | 'wire', sessionId: number }
    | { op: 'exec' | 'stream', sessionId: number, command: string, env?: Record<string, string> }
    | { op: 'container-exec' | 'container-stream', container: string, command: string, env?: Record<string, string> }
    | { op: 'is-running', sessionId: number }

export const sandbox = registerFake({
  stacks: new Map<number, 'running' | 'stopped'>(),
  createdAt: new Map<number, Date>(),
  // The web container runs, but another part of the stack is gone, stopped or unhealthy.
  halfUp: new Set<number>(),
  events: [] as SandboxEvent[],
  failing: new Set<string>(),
  previewIp: '127.0.0.1' as string | null,
  logs: new Map<number, Record<string, string>>(),
  // Wraps every effect: tests use it to block, fail or interleave an operation.
  around: null as null | (<T>(event: SandboxEvent, apply: () => T) => Promise<T>),

  reset() {
    this.stacks.clear()
    this.createdAt.clear()
    this.halfUp.clear()
    this.events = []
    this.failing.clear()
    this.previewIp = '127.0.0.1'
    this.logs.clear()
    this.around = null
  },
  isRunning(sessionId: number) {
    return this.stacks.get(sessionId) === 'running'
  },
  commands(sessionId?: number) {
    return this.events.flatMap(e => (e.op === 'exec' || e.op === 'stream') && (sessionId === undefined || e.sessionId === sessionId) ? [e.command] : [])
  },
  whenRun(command: string, then: () => void) {
    this.around = async (event, apply) => {
      const result = await apply()
      if ('command' in event && event.command === command) then()
      return result
    }
  },
  envOf(command: string) {
    const event = this.events.find(e => 'command' in e && e.command === command)
    return event && 'env' in event ? event.env : undefined
  },
  ops(sessionId?: number) {
    return this.events.filter(e => 'sessionId' in e && (sessionId === undefined || e.sessionId === sessionId)).map(e => e.op)
  },
})

async function effect<T>(event: SandboxEvent, apply: () => T): Promise<T> {
  if (event.op !== 'is-running') sandbox.events.push(event)
  return sandbox.around ? sandbox.around(event, apply) : apply()
}

const fakes = {
  knechtContainer: async () => null,
  listRunServices: async (sessionId: number) => Object.keys(sandbox.logs.get(sessionId) ?? {}),
  serviceLogs: async (sessionId: number, service: string, lines: number | 'all') => {
    const text = sandbox.logs.get(sessionId)?.[service] ?? ''
    return lines === 'all' ? text : text.split('\n').slice(-lines).join('\n')
  },
  resolveContainerUser: async () => ({ uid: 1000, gid: 1000, user: 'web', home: '/tmp' }),
  warmUpDdev: async () => {},
  ddevWebImage: async () => 'ddev/ddev-webserver:test',
  sharedWebImage: async () => 'knecht-web:test',
  ensureSharedWebImage: async () => {},
  ddevDefaultDatabase: async () => 'mariadb:11.8',
  ensurePackageCache: async () => {},
  mountPresent: async () => true,
  attachKnecht: async () => {},
  exposedPorts: async () => [],

  startEnvStack: (sessionId: number, _log?: (text: string) => void, signal?: AbortSignal) => effect({ op: 'start', sessionId }, () => {
    signal?.throwIfAborted()
    sandbox.stacks.set(sessionId, 'running')
    sandbox.createdAt.set(sessionId, new Date())
    sandbox.halfUp.delete(sessionId)
  }),
  stopEnvStack: (sessionId: number) => effect({ op: 'stop', sessionId }, () => {
    if (sandbox.isRunning(sessionId)) sandbox.stacks.set(sessionId, 'stopped')
  }),
  removeEnvStack: (sessionId: number) => effect({ op: 'remove', sessionId }, () => {
    sandbox.stacks.delete(sessionId)
  }),
  envStackRunning: (sessionId: number) => effect({ op: 'is-running', sessionId }, () => sandbox.isRunning(sessionId)),
  intactStackCreatedAt: async (sessionId: number) => sandbox.isRunning(sessionId) && !sandbox.halfUp.has(sessionId) ? sandbox.createdAt.get(sessionId) ?? null : null,
  wireNetworks: (sessionId: number) => effect({ op: 'wire', sessionId }, () => {}),
  forgetPreview: (sessionId: number) => {
    sandbox.events.push({ op: 'forget-preview', sessionId })
  },
  resolvePreview: async () => sandbox.previewIp,
  resolveContainerIp: async () => sandbox.previewIp,

  execInSandbox: ((sessionId: number, command: string[], _options?: unknown, env?: Record<string, string>) =>
    effect({ op: 'exec', sessionId, command: command.join(' '), env }, () => ({ stdout: '', stderr: '', exitCode: 0 }))) as unknown as typeof Sandbox.execInSandbox,
  execInContainer: ((container: string, command: string[], _options?: unknown, env?: Record<string, string>) =>
    effect({ op: 'container-exec', container, command: command.join(' '), env }, () => ({ stdout: '', stderr: '', exitCode: 0 }))) as unknown as typeof Sandbox.execInContainer,
  streamInSandbox: (sessionId: number, command: string[], _log: (text: string) => void, env?: Record<string, string>, signal?: AbortSignal) => {
    const line = command.join(' ')
    return effect({ op: 'stream', sessionId, command: line, env }, () => {
      signal?.throwIfAborted()
      return { code: sandbox.failing.has(line) ? 1 : 0, tail: '' }
    })
  },
  streamInContainer: (container: string, command: string[], _log: (text: string) => void, env?: Record<string, string>, signal?: AbortSignal) => {
    const line = command.join(' ')
    return effect({ op: 'container-stream', container, command: line, env }, () => {
      signal?.throwIfAborted()
      return { code: sandbox.failing.has(line) ? 1 : 0, tail: '' }
    })
  },
  stopTaggedProcesses: async () => true,
  copyIntoContainer: async () => {},
  spawnInContainer: () => notFaked('spawnInContainer'),
} satisfies Omit<typeof Sandbox, Pure>

export async function module(importOriginal: () => Promise<typeof Sandbox>): Promise<typeof Sandbox> {
  return { ...await importOriginal(), ...fakes }
}
