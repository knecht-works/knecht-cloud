import { mkdirSync } from 'node:fs'
import fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { getSessionRow, makeProject, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

type Stack = 'none' | 'running' | 'stopped'
const busy = new Map<number, number>()
const overlapped = new Set<number>()
let scheduler: { schedule: <T>(p: Promise<T>) => Promise<T> }

// Every side effect yields to the scheduler, so fast-check decides what interleaves with it.
async function yieldTo<T>(sessionId: number, apply: () => T): Promise<T> {
  const running = (busy.get(sessionId) ?? 0) + 1
  busy.set(sessionId, running)
  if (running > 1) overlapped.add(sessionId)
  try {
    await scheduler.schedule(Promise.resolve())
    return apply()
  }
  finally {
    busy.set(sessionId, busy.get(sessionId)! - 1)
  }
}

function world(sessionId: number): { stack: Stack, workspace: boolean } {
  return { stack: sandbox.stacks.get(sessionId) ?? 'none', workspace: workspace.running.has(sessionId) }
}

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/db-base', () => ({
  archiveDbVolume: async () => {},
  archivedDbVolume: () => null,
  readyDbBase: async () => null,
}))
vi.mock('#server/daemon/ddev', () => ({ checkoutEnv: () => ({ sharedFolders: { value: [] } }), configureSessionEnv: async () => ({ env: { hosts: { value: [] }, bootCommands: { value: '', source: 'default' } }, warnings: [], devServerPort: null }) }))
vi.mock('#server/daemon/git', () => ({
  prepareSessionCheckout: async (_project: unknown, id: number) => {
    const { sessionCheckoutDir } = await import('#server/utils/storage')
    mkdirSync(sessionCheckoutDir(id), { recursive: true })
  },
}))
vi.mock('#server/git', () => ({ gitProvider: () => ({ credentials: async () => ({}) }) }))
vi.mock('#server/utils/preview-certs', () => ({ warmPreviewCertificates: () => {} }))

const { db, schema } = await import('#server/db')
const { cancelOperation } = await import('#server/daemon/session-env')
const { archiveEnv, bootSessionEnv, deleteEnv, envTransition, rebootEnv, releaseWorkspace, reviveEnv, reviveWithoutPreview, stopEnv } = await import('#server/daemon/envs')

const COMMANDS = ['boot', 'cancel', 'cancelOperation', 'stop', 'stopByHand', 'reboot', 'archive', 'revive', 'lend', 'delete'] as const
type Command = typeof COMMANDS[number]

function seed(sessionId: number, envState: 'up' | 'stopped' | 'archived', tier: 'code' | 'preview'): void {
  if (tier === 'preview' && envState !== 'archived') sandbox.stacks.set(sessionId, envState === 'up' ? 'running' : 'stopped')
  if (tier === 'code' && envState === 'up') workspace.running.add(sessionId)
}

beforeEach(() => {
  busy.clear()
  overlapped.clear()
  sandbox.around = async (event, apply) => 'sessionId' in event ? yieldTo(event.sessionId, apply) : apply()
  workspace.around = (event, apply) => yieldTo(event.sessionId, apply)
})

function perform(sessionId: number, command: Command, aborts: AbortController[]): Promise<unknown> {
  switch (command) {
    case 'boot': {
      const abort = new AbortController()
      aborts.push(abort)
      return bootSessionEnv(sessionId, async () => ({ projectCommands: 'install\nbuild', signal: abort.signal }))
    }
    case 'cancel':
      for (const abort of aborts) abort.abort()
      return Promise.resolve()
    case 'cancelOperation':
      cancelOperation(sessionId)
      return Promise.resolve()
    case 'stop': return stopEnv(sessionId)
    case 'stopByHand': return stopEnv(sessionId, { byHand: true })
    case 'reboot': return rebootEnv(sessionId)
    case 'archive': return archiveEnv(sessionId)
    case 'revive': return reviveEnv(sessionId)
    case 'lend': return reviveWithoutPreview(sessionId).then(() => releaseWorkspace(sessionId))
    case 'delete':
      if (!getSessionRow(sessionId)) return Promise.resolve()
      db.delete(schema.sessions).where(eq(schema.sessions.id, sessionId)).run()
      return deleteEnv(sessionId)
  }
}

const ENV_STATES = ['up', 'stopped', 'archived'] as const
const TIERS = ['code', 'preview'] as const

// state, tier, operation: state, tier, stack, workspace
const TABLE: [string, string, Command, string, string, Stack, boolean][] = [
  ['up', 'code', 'boot', 'up', 'preview', 'running', false],
  ['up', 'code', 'stop', 'stopped', 'code', 'none', false],
  ['up', 'code', 'reboot', 'up', 'code', 'none', true],
  ['up', 'code', 'archive', 'up', 'code', 'none', true],
  ['up', 'code', 'revive', 'up', 'code', 'none', true],
  ['up', 'code', 'lend', 'up', 'code', 'none', true],
  ['up', 'preview', 'boot', 'up', 'preview', 'running', false],
  ['up', 'preview', 'stop', 'stopped', 'preview', 'stopped', false],
  ['up', 'preview', 'reboot', 'up', 'preview', 'running', false],
  ['up', 'preview', 'archive', 'up', 'preview', 'running', false],
  ['up', 'preview', 'revive', 'up', 'preview', 'running', false],
  ['up', 'preview', 'lend', 'up', 'preview', 'running', false],
  ['stopped', 'code', 'boot', 'up', 'preview', 'running', false],
  ['stopped', 'code', 'stop', 'stopped', 'code', 'none', false],
  ['stopped', 'code', 'reboot', 'up', 'code', 'none', true],
  ['stopped', 'code', 'archive', 'archived', 'code', 'none', false],
  ['stopped', 'code', 'revive', 'up', 'code', 'none', true],
  ['stopped', 'code', 'lend', 'stopped', 'code', 'none', false],
  ['stopped', 'preview', 'boot', 'up', 'preview', 'running', false],
  ['stopped', 'preview', 'stop', 'stopped', 'preview', 'stopped', false],
  ['stopped', 'preview', 'reboot', 'up', 'preview', 'running', false],
  ['stopped', 'preview', 'archive', 'archived', 'preview', 'none', false],
  ['stopped', 'preview', 'revive', 'up', 'preview', 'running', false],
  ['stopped', 'preview', 'lend', 'stopped', 'preview', 'stopped', false],
  ['archived', 'code', 'boot', 'up', 'preview', 'running', false],
  ['archived', 'code', 'stop', 'archived', 'code', 'none', false],
  ['archived', 'code', 'reboot', 'archived', 'code', 'none', false],
  ['archived', 'code', 'archive', 'archived', 'code', 'none', false],
  ['archived', 'code', 'revive', 'up', 'code', 'none', true],
  ['archived', 'code', 'lend', 'up', 'code', 'none', true],
  ['archived', 'preview', 'boot', 'up', 'preview', 'running', false],
  ['archived', 'preview', 'stop', 'archived', 'preview', 'none', false],
  ['archived', 'preview', 'reboot', 'archived', 'preview', 'none', false],
  ['archived', 'preview', 'archive', 'archived', 'preview', 'none', false],
  ['archived', 'preview', 'revive', 'up', 'preview', 'running', false],
  ['archived', 'preview', 'lend', 'up', 'preview', 'running', false],
]

describe('session environment, one operation at a time', () => {
  it.each(TABLE)('%s %s session, %s: ends %s %s, stack %s, workspace %s', async (envState, tier, command, state, endTier, stack, workspaceUp) => {
    scheduler = { schedule: p => p }
    const id = makeSession(makeProject(), { envState: envState as typeof ENV_STATES[number], tier: tier as typeof TIERS[number] }).id
    seed(id, envState as typeof ENV_STATES[number], tier as typeof TIERS[number])
    await perform(id, command, []).catch(() => {})
    expect(getSessionRow(id)).toMatchObject({ envState: state, tier: endTier, envOperation: null })
    expect(world(id)).toMatchObject({ stack, workspace: workspaceUp })
  })
})

describe('session environment under random operations', () => {
  it('keeps the containers in line with the session, whatever runs in between', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.constantFrom(...ENV_STATES),
        fc.constantFrom(...TIERS),
        fc.array(fc.constantFrom(...COMMANDS), { minLength: 1, maxLength: 8 }),
        async (s, envState, tier, commands) => {
          scheduler = s
          const id = makeSession(makeProject(), { envState, tier }).id
          seed(id, envState, tier)
          const aborts: AbortController[] = []
          const done = commands.map(command => s.schedule(Promise.resolve()).then(() => perform(id, command, aborts)))
          await s.waitFor(Promise.allSettled(done))

          const w = world(id)
          const session = getSessionRow(id)
          expect(overlapped.has(id)).toBe(false)
          expect(envTransition(id)).toBeNull()
          if (!session) {
            expect(w).toMatchObject({ stack: 'none', workspace: false })
            return
          }
          expect(session.envOperation).toBeNull()
          if (session.envState === 'up' && session.tier === 'preview') expect(w.stack).toBe('running')
          if (session.envState === 'up' && session.tier === 'code') expect(w).toMatchObject({ workspace: true })
          if (session.envState !== 'up') expect(w.stack).not.toBe('running')
          if (session.envState !== 'up') expect(w.workspace).toBe(false)
        },
      ),
      { numRuns: 300 },
    )
  })
})
