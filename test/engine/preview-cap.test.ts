import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
// The memory gate reads the machine the tests run on.
vi.mock('#server/daemon/boot-gate', () => ({
  bootSlot: async () => () => {},
  withBootSlot: async (_sessionId: number, _log: unknown, _signal: unknown, fn: () => Promise<unknown>) => fn(),
}))

const { db, schema } = await import('#server/db')
const { reviveEnv } = await import('#server/daemon/envs')
const { updateSettings } = await import('#server/utils/settings')

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)

function preview(envState: 'up' | 'stopped', lastActivity: Date): number {
  const id = makeSession(makeProject(), { envState, tier: 'preview', previewLastSeen: lastActivity }).id
  if (envState === 'up') sandbox.stacks.set(id, 'running')
  return id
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
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the limit on running previews', () => {
  it('never stops a preview a run works in, and takes the next oldest instead', async () => {
    updateSettings({ maxRunningPreviews: 2 })
    const working = preview('up', hoursAgo(3))
    runIn(working)
    const idle = preview('up', hoursAgo(1))
    const waking = preview('stopped', hoursAgo(5))

    await reviveEnv(waking)

    expect([stateOf(working), stateOf(idle), stateOf(waking)]).toEqual(['up', 'stopped', 'up'])
  })

  it('takes the place of a mention that waits for its next turn: that turn may need the slot this boot holds', async () => {
    updateSettings({ maxRunningPreviews: 1 })
    const between = preview('up', hoursAgo(3))
    const run = makeRun(makeProject(), [], { sessionId: between, status: 'running', kind: 'mention' })
    db.insert(schema.followups).values({ sessionId: between, runId: run.id, prompt: 'go on', origin: 'agent', status: 'queued' }).run()
    const waking = preview('stopped', hoursAgo(5))

    await reviveEnv(waking)

    expect([stateOf(between), stateOf(waking)]).toEqual(['stopped', 'up'])
  })

  it('waits while every running preview is in use and starts as soon as one is free', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    updateSettings({ maxRunningPreviews: 1 })
    const working = preview('up', hoursAgo(3))
    const run = runIn(working)
    const waking = preview('stopped', hoursAgo(5))

    const revived = reviveEnv(waking)
    await vi.advanceTimersByTimeAsync(6000)
    expect(sandbox.isRunning(waking)).toBe(false)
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
