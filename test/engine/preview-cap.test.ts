import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'

const startEnvStack = vi.fn(async (_sessionId: number) => {})
const stopEnvStack = vi.fn(async (_sessionId: number) => {})
vi.mock('#server/daemon/sandbox', () => ({
  envStackRunning: async () => true,
  forgetPreview: () => {},
  removeEnvStack: async () => {},
  runTag: () => ({}),
  startEnvStack: (sessionId: number) => startEnvStack(sessionId),
  stopEnvStack: (sessionId: number) => stopEnvStack(sessionId),
  streamInSandbox: async () => ({ code: 0, tail: '' }),
}))
vi.mock('#server/daemon/workspace', () => ({
  ensureWorkspaceUp: async () => {},
  removeWorkspace: async () => {},
}))
// The memory gate reads the machine the tests run on.
vi.mock('#server/daemon/boot-gate', () => ({
  bootSlot: async () => () => {},
  withBootSlot: async (_sessionId: number, _log: unknown, _signal: unknown, fn: () => Promise<unknown>) => fn(),
}))

const { db, schema } = await import('#server/db')
const { bootEnv, rebootEnv, reviveEnv } = await import('#server/daemon/envs')
const { updateSettings } = await import('#server/utils/settings')

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)

function preview(envState: 'up' | 'stopped', lastActivity: Date): number {
  return makeSession(makeProject(), { envState, tier: 'preview', previewLastSeen: lastActivity }).id
}

function runIn(sessionId: number) {
  return makeRun(makeProject(), [], { sessionId, status: 'running' })
}

function finish(runId: number): void {
  db.update(schema.runs).set({ status: 'success' }).where(eq(schema.runs.id, runId)).run()
}

const stateOf = (sessionId: number) => getSessionRow(sessionId).envState

beforeEach(() => {
  db.update(schema.sessions).set({ envState: 'stopped' }).run()
  db.update(schema.runs).set({ status: 'success' }).run()
  startEnvStack.mockClear()
  stopEnvStack.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the limit on running previews', () => {
  it('stops the preview unused the longest when one more starts at the limit', async () => {
    updateSettings({ maxRunningPreviews: 2 })
    const oldest = preview('up', hoursAgo(3))
    const recent = preview('up', hoursAgo(1))
    const waking = preview('stopped', hoursAgo(5))

    await reviveEnv(waking)

    expect(stopEnvStack).toHaveBeenCalledExactlyOnceWith(oldest)
    expect([stateOf(oldest), stateOf(recent), stateOf(waking)]).toEqual(['stopped', 'up', 'up'])
    expect(getSessionRow(oldest).wakeOnVisit).toBe(true)
  })

  it('stops nothing while there is room', async () => {
    updateSettings({ maxRunningPreviews: 3 })
    const a = preview('up', hoursAgo(3))
    const b = preview('up', hoursAgo(1))
    const waking = preview('stopped', hoursAgo(5))

    await reviveEnv(waking)

    expect(stopEnvStack).not.toHaveBeenCalled()
    expect([stateOf(a), stateOf(b), stateOf(waking)]).toEqual(['up', 'up', 'up'])
  })

  it('never stops a preview a run works in, and takes the next oldest instead', async () => {
    updateSettings({ maxRunningPreviews: 2 })
    const working = preview('up', hoursAgo(3))
    runIn(working)
    const idle = preview('up', hoursAgo(1))
    const waking = preview('stopped', hoursAgo(5))

    await reviveEnv(waking)

    expect([stateOf(working), stateOf(idle), stateOf(waking)]).toEqual(['up', 'stopped', 'up'])
  })

  it('stops a preview whose run still waits in the queue', async () => {
    updateSettings({ maxRunningPreviews: 1 })
    const queued = preview('up', hoursAgo(1))
    makeRun(makeProject(), [], { sessionId: queued, status: 'queued' })
    const booting = makeSession(makeProject(), { envState: 'up' }).id

    await bootEnv(booting, { dbFile: null, projectCommands: '' })

    expect([stateOf(queued), stateOf(booting)]).toEqual(['stopped', 'up'])
  })

  it('makes room for a code session that boots its preview', async () => {
    updateSettings({ maxRunningPreviews: 1 })
    const idle = preview('up', hoursAgo(1))
    const booting = makeSession(makeProject(), { envState: 'up' }).id

    await bootEnv(booting, { dbFile: null, projectCommands: '' })

    expect(stateOf(idle)).toBe('stopped')
    expect(getSessionRow(booting)).toMatchObject({ envState: 'up', tier: 'preview' })
  })

  it('lets a preview that already runs restart in its own place', async () => {
    updateSettings({ maxRunningPreviews: 1 })
    const only = preview('up', hoursAgo(1))

    await rebootEnv(only)

    expect(stopEnvStack).not.toHaveBeenCalled()
    expect(stateOf(only)).toBe('up')
  })

  it('waits while every running preview is in use and starts as soon as one is free', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    updateSettings({ maxRunningPreviews: 1 })
    const working = preview('up', hoursAgo(3))
    const run = runIn(working)
    const waking = preview('stopped', hoursAgo(5))

    const revived = reviveEnv(waking)
    await vi.advanceTimersByTimeAsync(6000)
    expect(startEnvStack).not.toHaveBeenCalled()
    expect(getSessionRow(waking)).toMatchObject({ envState: 'stopped', envOperation: 'waiting' })
    expect(stateOf(working)).toBe('up')

    finish(run.id)
    await vi.advanceTimersByTimeAsync(6000)
    await revived

    expect([stateOf(working), stateOf(waking)]).toEqual(['stopped', 'up'])
    expect(getSessionRow(waking).envOperation).toBeNull()
  })

  it('gives the last free place to one of two previews that start at the same time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    updateSettings({ maxRunningPreviews: 2 })
    const working = preview('up', hoursAgo(3))
    const run = runIn(working)
    const first = preview('stopped', hoursAgo(5))
    const second = preview('stopped', hoursAgo(5))

    const both = Promise.all([reviveEnv(first), reviveEnv(second)])
    await vi.advanceTimersByTimeAsync(1000)
    expect([stateOf(first), stateOf(second)].sort()).toEqual(['stopped', 'up'])

    finish(run.id)
    await vi.advanceTimersByTimeAsync(6000)
    await both

    expect([stateOf(working), stateOf(first), stateOf(second)]).toEqual(['stopped', 'up', 'up'])
  })
})
