import { execFileSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import type { ActionRuntime } from '#server/workflows/actions'
import type { Project } from '#server/db/schema'
import { getSessionRow, makeProject, makeRun, makeSession } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'
import { expectInOrder } from '../helpers/order'
import { appendRunLog, readRunLog } from '#server/stores/runs'
import { runLogArchivePath } from '#server/utils/run-logs'
import { remoteWithMain } from '../helpers/git-remote'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
const dbVolumes = vi.hoisted(() => ({ restored: [] as string[], cloned: [] as string[], removed: [] as number[], base: null as { volume: string, database: string } | null, whileBuilding: null as (() => void) | null }))
vi.mock('#server/daemon/db-base', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/db-base')>(),
  archiveDbVolume: async () => {},
  removeDbVolumes: async (sessionId: number) => {
    dbVolumes.removed.push(sessionId)
  },
  cloneDbBase: async (_sessionId: number, base: { volume: string }) => {
    dbVolumes.cloned.push(base.volume)
  },
  sessionDbBase: async () => {
    dbVolumes.whileBuilding?.()
    if (!dbVolumes.base) throw new Error('Dump import failed: boom')
    return dbVolumes.base
  },
  restoreDbVolume: async (_sessionId: number, archive: string) => {
    dbVolumes.restored.push(archive)
  },
}))
const waitForDevServer = vi.fn(async (_sessionId: number, _port: number, _signal?: AbortSignal) => {})
const devServerNote = vi.fn(async (_sessionId: number): Promise<string | null> => null)
const devServerOutput = vi.fn(async (_sessionId: number, _since: Date) => '')
vi.mock('#server/daemon/dev-server', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/dev-server')>(),
  devServerOutput: (sessionId: number, since: Date) => devServerOutput(sessionId, since),
  devServerNote: (sessionId: number) => devServerNote(sessionId),
  waitForDevServer: (sessionId: number, port: number, signal?: AbortSignal) => waitForDevServer(sessionId, port, signal),
}))
const webContainerFailure = vi.fn(async (_sessionId: number, _since: Date, _opts: { startFailed: boolean }) => '')
vi.mock('#server/daemon/web-container', () => ({
  webContainerFailure: (sessionId: number, since: Date, opts: { startFailed: boolean }) => webContainerFailure(sessionId, since, opts),
}))

const origin = vi.hoisted(() => ({ url: '' }))
vi.mock('#server/git', async () => {
  const { credentialsFor } = await import('../helpers/git-remote')
  return { gitProvider: () => ({ credentials: async () => credentialsFor(origin.url) }) }
})

const { db, schema } = await import('#server/db')
const { archiveEnv, archiveExpiresAt, archiveStaleEnvs, bootEnv, deleteEnv, envTransition, reapExpiredArchives, dropPreview, rebootEnv, rehydrateEnv, releaseWorkspace, reviveEnv, reviveWithoutPreview, stopEnv } = await import('#server/daemon/envs')
const { cancelOperation, inMailbox, OperationCancelled, SessionGone } = await import('#server/daemon/session-env')
const { sessionArchiveDir, sessionCheckoutDir } = await import('#server/utils/storage')
const { updateSettings } = await import('#server/utils/settings')
const { ddevStartAction } = await import('#server/workflows/actions/ddev-start')

function freshSession(project: Project) {
  const session = makeSession(project, { previewPort: 3000, envState: 'up' })
  workspace.running.add(session.id)
  return session
}

beforeEach(() => {
  dbVolumes.restored.length = 0
  dbVolumes.cloned.length = 0
  dbVolumes.removed.length = 0
  dbVolumes.base = null
  dbVolumes.whileBuilding = null
  waitForDevServer.mockReset()
  devServerOutput.mockReset()
  webContainerFailure.mockReset()
})

describe('bootEnv', () => {
  it('runs the boot commands with the dev server stopped and removes the workspace only once the dev server answers', async () => {
    const session = freshSession(makeProject())
    const seen: string[] = []
    sandbox.around = async (event, apply) => {
      seen.push('command' in event ? event.command : event.op)
      return apply()
    }
    workspace.around = async (event, apply) => {
      seen.push(`workspace ${event.op}`)
      return apply()
    }
    waitForDevServer.mockImplementationOnce(async () => {
      seen.push('dev server answers')
    })
    await bootEnv(session.id, { projectCommands: 'pnpm install', stepCommands: 'pnpm run build' })
    expectInOrder(seen, [
      'start',
      'supervisorctl stop webextradaemons:knecht-dev',
      'bash -lc pnpm install',
      'bash -lc pnpm run build',
      'supervisorctl start webextradaemons:knecht-dev',
      'dev server answers',
      'workspace remove',
    ])
  })

  it.each([
    ['copies the project base', { dbBase: { volume: 'knecht-base-1', database: 'mariadb:11.8' } }, 'knecht-base-1'],
    ['restores the archived volume', { dbArchive: '/archives/db-mariadb.tar.gz' }, '/archives/db-mariadb.tar.gz'],
  ])('%s before ddev starts', async (_name, source, volume) => {
    const session = freshSession(makeProject())
    let filledAtStart: string[] = []
    sandbox.around = async (event, apply) => {
      if (event.op === 'start') filledAtStart = [...dbVolumes.cloned, ...dbVolumes.restored]
      return apply()
    }
    await bootEnv(session.id, { projectCommands: '', ...source })
    expect(filledAtStart).toEqual([volume])
  })

  it('tags the boot commands with the run, so a cancel finds them, but not the dev server', async () => {
    const session = freshSession(makeProject())
    await bootEnv(session.id, { projectCommands: 'pnpm install', stepCommands: 'pnpm run build', runId: 42 })
    const tag = { KNECHT_RUN_TAG: '42' }
    expect(sandbox.envOf('bash -lc pnpm install')).toEqual(tag)
    expect(sandbox.envOf('bash -lc pnpm run build')).toEqual(tag)
    expect(sandbox.envOf('supervisorctl stop webextradaemons:knecht-dev')).toBeUndefined()
    expect(sandbox.envOf('supervisorctl start webextradaemons:knecht-dev')).toBeUndefined()
  })

  it('starts no further boot command once the run is cancelled', async () => {
    const session = freshSession(makeProject())
    const cancel = new AbortController()
    // A cancelled `docker exec` client can still report exit code 0.
    sandbox.whenRun('bash -lc ddev npm install', () => cancel.abort())
    const log: string[] = []
    await expect(bootEnv(session.id, { projectCommands: 'ddev npm install\nddev craft up', log: text => log.push(text), signal: cancel.signal })).rejects.toThrow()
    expect(sandbox.commands()).not.toContain('bash -lc ddev craft up')
    expect(log.join('')).not.toContain('ddev craft up')
    expect(sandbox.stacks.has(session.id)).toBe(false)
  })

  it('shows the environment as stopping as soon as the run is cancelled', async () => {
    const session = freshSession(makeProject())
    const cancel = new AbortController()
    let seen: string | null = null
    sandbox.whenRun('bash -lc pnpm install', () => {
      cancel.abort()
      seen = envTransition(session.id)
    })
    await expect(inMailbox(session.id, 'booting', () => bootEnv(session.id, { projectCommands: 'pnpm install', signal: cancel.signal }))).rejects.toThrow()
    expect(seen).toBe('stopping')
    expect(envTransition(session.id)).toBeNull()
  })

  it('stops a session only after the boot under way finished', async () => {
    const session = freshSession(makeProject())
    let stop: Promise<void> | undefined
    sandbox.whenRun('bash -lc pnpm install', () => {
      stop = stopEnv(session.id)
    })
    await inMailbox(session.id, 'booting', () => bootEnv(session.id, { projectCommands: 'pnpm install' }))
    expect(getSessionRow(session.id).envState).toBe('up')
    expect(sandbox.isRunning(session.id)).toBe(true)
    await stop
    expect(sandbox.stacks.get(session.id)).toBe('stopped')
    expect(getSessionRow(session.id).envState).toBe('stopped')
  })

  it('removes the stack when the run is cancelled while the dev server starts', async () => {
    const session = freshSession(makeProject())
    const cancel = new AbortController()
    devServerNote.mockClear()
    waitForDevServer.mockImplementationOnce(async (_sessionId, _port, signal) => {
      cancel.abort()
      signal?.throwIfAborted()
    })
    await expect(bootEnv(session.id, { projectCommands: '', signal: cancel.signal })).rejects.toThrow()
    expect(sandbox.stacks.has(session.id)).toBe(false)
    expect(devServerNote).not.toHaveBeenCalled()
  })

  it('stops the stack when the dev server never answers', async () => {
    const session = freshSession(makeProject())
    db.update(schema.sessions).set({ envState: 'archived' }).where(eq(schema.sessions.id, session.id)).run()
    waitForDevServer.mockRejectedValueOnce(new Error('did not answer'))
    await expect(bootEnv(session.id, { projectCommands: '' })).rejects.toThrow('did not answer')
    expect(sandbox.stacks.get(session.id)).toBe('stopped')
    expect(getSessionRow(session.id).envState).toBe('archived')
  })

  it.each([
    ['never answers', () => { waitForDevServer.mockRejectedValueOnce(new Error('did not answer')) }],
  ])('logs the dev server\'s own output when it %s', async (_case, breakDevServer) => {
    const session = freshSession(makeProject())
    breakDevServer()
    devServerOutput.mockResolvedValueOnce('Error: Request failed with status 403: rate limit exceeded\n')
    const log: string[] = []
    await expect(bootEnv(session.id, { projectCommands: '', log: text => log.push(text) })).rejects.toThrow()
    expect(log.join('')).toContain('rate limit exceeded')
  })
})

describe('a dead web container', () => {
  it.each([
    ['a boot command fails', false, () => {
      sandbox.failing.add('bash -lc npm run build')
    }],
    ['ddev start fails', true, () => {
      sandbox.around = async (event, apply) => {
        if (event.op === 'start') throw new Error('ddev start exited with code 1')
        return apply()
      }
    }],
  ])('logs why the web container died when %s, before the stack is stopped', async (_case, startFailed, breakBoot) => {
    const session = freshSession(makeProject())
    breakBoot()
    let stoppedBeforeRead: boolean | undefined
    webContainerFailure.mockImplementationOnce(async (_sessionId, _since, opts) => {
      stoppedBeforeRead = sandbox.ops(session.id).includes('stop')
      return `\n▶ The web container ran out of memory (startFailed: ${opts.startFailed})\n`
    })
    const log: string[] = []
    await expect(bootEnv(session.id, { projectCommands: 'npm run build', log: text => log.push(text) })).rejects.toThrow()
    expect(log.join('')).toContain(`ran out of memory (startFailed: ${startFailed})`)
    expect(stoppedBeforeRead).toBe(false)
    expect(sandbox.ops(session.id)).toContain('stop')
  })

  it('reads nothing when the boot was cancelled', async () => {
    const session = freshSession(makeProject())
    const cancel = new AbortController()
    sandbox.around = async (event, apply) => {
      if (event.op === 'start') cancel.abort(new Error('cancelled'))
      return apply()
    }
    await expect(bootEnv(session.id, { projectCommands: '', signal: cancel.signal })).rejects.toThrow()
    expect(webContainerFailure).not.toHaveBeenCalled()
  })
})

describe('ddev-start action', () => {
  function bootStep(project: Project, sessionId: number, signal: AbortSignal, log: (text: string) => void = () => {}, checkoutDir = mkdtempSync(join(tmpdir(), 'knecht-checkout-'))) {
    const rt = {
      sessionId,
      project,
      checkoutDir,
      log,
      signal,
      sandbox: { ensureUp: async () => {} },
    } as unknown as ActionRuntime
    return ddevStartAction.run({ type: 'ddev-start' }, rt)
  }

  it('leaves the session stopped, not up, when a boot command is killed (exit 137)', async () => {
    const project = makeProject({ bootCommands: 'ddev npm run build' })
    const session = freshSession(project)
    sandbox.failing.add('bash -lc ddev npm run build')
    await expect(bootStep(project, session.id, new AbortController().signal)).rejects.toThrow()
    expect(sandbox.stacks.get(session.id)).toBe('stopped')
    expect(workspace.running.has(session.id)).toBe(false)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'stopped', tier: 'code', wakeOnVisit: false })
  })

  it('leaves an up code session as it was when the run is cancelled mid-boot', async () => {
    const project = makeProject({ bootCommands: 'ddev npm run build' })
    const session = freshSession(project)
    const cancel = new AbortController()
    sandbox.whenRun('bash -lc ddev npm run build', () => cancel.abort())
    const log: string[] = []
    await expect(bootStep(project, session.id, cancel.signal, text => log.push(text))).rejects.toThrow()
    expect(sandbox.stacks.has(session.id)).toBe(false)
    expect(workspace.running.has(session.id)).toBe(true)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'code', envOperation: null })
    expect(log.join('')).toContain('Boot cancelled, the environment is back to how it was')
  })

  it('fails a boot that runs out of time like any failed boot, not like a cancel', async () => {
    const project = makeProject({ bootCommands: 'ddev npm run build' })
    const session = freshSession(project)
    const timed = new AbortController()
    sandbox.whenRun('bash -lc ddev npm run build', () => timed.abort(new DOMException('The operation timed out.', 'TimeoutError')))
    const log: string[] = []
    await expect(bootStep(project, session.id, timed.signal, text => log.push(text))).rejects.toThrow()
    expect(sandbox.stacks.get(session.id)).toBe('stopped')
    expect(workspace.running.has(session.id)).toBe(false)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'stopped', tier: 'code' })
    expect(log.join('')).not.toContain('Boot cancelled')
  })

  it('promotes the session when a retry boots it after the first attempt failed', async () => {
    const project = makeProject({ bootCommands: 'ddev npm run build' })
    const session = freshSession(project)
    db.update(schema.sessions).set({ envState: 'up' }).where(eq(schema.sessions.id, session.id)).run()
    const rt = {
      sessionId: session.id,
      project,
      checkoutDir: mkdtempSync(join(tmpdir(), 'knecht-checkout-')),
      log: () => {},
      signal: new AbortController().signal,
      sandbox: { ensureUp: async () => {} },
    } as unknown as ActionRuntime
    sandbox.failing.add('bash -lc ddev npm run build')
    await expect(ddevStartAction.run({ type: 'ddev-start' }, rt)).rejects.toThrow()
    sandbox.failing.clear()
    await ddevStartAction.run({ type: 'ddev-start' }, rt)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'preview', wakeOnVisit: true })
  })

  it('copies the project\'s base into a session of a project with a dump', async () => {
    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const project = makeProject({ dbDumpPath: '/uploads/project.sql.gz', database: 'mariadb:11.8' })
    const session = freshSession(project)
    await bootStep(project, session.id, new AbortController().signal)
    expect(dbVolumes.cloned).toEqual(['knecht-base-1'])
    expect(sandbox.commands(session.id).filter(c => c.startsWith('ddev import-db'))).toEqual([])
  })

  it('fails the boot with the import\'s error instead of importing the dump itself', async () => {
    const project = makeProject({ dbDumpPath: '/uploads/project.sql.gz', database: 'mariadb:11.8' })
    const session = freshSession(project)
    await expect(bootStep(project, session.id, new AbortController().signal)).rejects.toThrow('Dump import failed: boom')
    expect(sandbox.ops(session.id)).not.toContain('start')
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'code' })
  })

  it('boots on the knecht.yaml the checkout holds at that moment, over the project\'s settings', async () => {
    const project = makeProject({ bootCommands: 'npm ci' })
    const session = makeSession(project, { envState: 'up', urlMode: 'env' })
    workspace.running.add(session.id)
    const dir = mkdtempSync(join(tmpdir(), 'knecht-checkout-'))
    writeFileSync(join(dir, 'knecht.yaml'), 'bootCommands:\n  - composer install\ndevServer:\n  command: npm run dev\n  port: 5173\nbaseUrls: database\n')
    mkdirSync(join(dir, '.ddev'))
    writeFileSync(join(dir, '.ddev', 'config.yaml'), 'name: demo\n')
    const log: string[] = []

    await bootStep(project, session.id, new AbortController().signal, text => log.push(text), dir)

    expect(sandbox.commands(session.id)).toContain('bash -lc composer install')
    expect(sandbox.commands(session.id)).not.toContain('bash -lc npm ci')
    expect(log.join('')).toContain('Boot commands (knecht.yaml):')
    expect(waitForDevServer).toHaveBeenCalledWith(session.id, 5173, expect.anything())
    expect(getSessionRow(session.id)).toMatchObject({ tier: 'preview', previewPort: 5173, urlMode: 'rewrite' })
  })

  it('leaves a booted session on its URL mode when the knecht.yaml changes it', async () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'up', tier: 'preview', urlMode: 'env' })
    const dir = mkdtempSync(join(tmpdir(), 'knecht-checkout-'))
    writeFileSync(join(dir, 'knecht.yaml'), 'baseUrls: database\n')

    await bootStep(project, session.id, new AbortController().signal, () => {}, dir)

    expect(getSessionRow(session.id)?.urlMode).toBe('env')
  })

  it('refuses to boot on a broken knecht.yaml, names what is wrong and leaves the session as it was', async () => {
    const project = makeProject({ bootCommands: 'npm ci' })
    const session = makeSession(project, { envState: 'up' })
    workspace.running.add(session.id)
    const dir = mkdtempSync(join(tmpdir(), 'knecht-checkout-'))
    writeFileSync(join(dir, 'knecht.yaml'), 'bootcommands:\n  - composer install\n')

    await expect(bootStep(project, session.id, new AbortController().signal, () => {}, dir))
      .rejects.toThrow('knecht.yaml: Unrecognized key: "bootcommands"')

    expect(sandbox.ops(session.id)).not.toContain('start')
    expect(workspace.running.has(session.id)).toBe(true)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'code' })
  })

  it('only revives a session that is already a preview', async () => {
    const project = makeProject({ bootCommands: 'pnpm install' })
    const session = makeSession(project)
    db.update(schema.sessions).set({ envState: 'up', tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    let revived = 0
    const rt = {
      sessionId: session.id,
      project,
      checkoutDir: '/nonexistent',
      log: () => {},
      signal: new AbortController().signal,
      sandbox: { ensureUp: async () => { revived++ } },
    } as unknown as ActionRuntime
    await ddevStartAction.run({ type: 'ddev-start' }, rt)
    expect(revived).toBe(1)
    expect(sandbox.ops(session.id)).not.toContain('start')
  })
})

describe('dropPreview', () => {
  function runningPreview(project: Project) {
    const session = makeSession(project, { previewPort: 3000 })
    db.update(schema.sessions).set({ envState: 'up', tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    sandbox.stacks.set(session.id, 'running')
    return session
  }

  it('drops the preview with its database, so the next start boots it fully from the dump', async () => {
    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const project = makeProject({ dbDumpPath: '/uploads/project.sql.gz', bootCommands: 'composer install' })
    const session = runningPreview(project)
    const run = makeRun(project, [], { sessionId: session.id, status: 'success' })
    db.insert(schema.runSteps).values({ runId: run.id, stepIndex: 0, stepId: 'boot', type: 'ddev-start', origin: 'workflow', params: { commands: 'npm ci' }, status: 'success' }).run()
    // Left behind by an earlier archive and restore.
    mkdirSync(sessionArchiveDir(session.id), { recursive: true })
    writeFileSync(join(sessionArchiveDir(session.id), 'db-mariadb.tar.gz'), '')
    await dropPreview(session.id, () => {})
    expect(dbVolumes.removed).toEqual([session.id])
    expect(sandbox.isRunning(session.id)).toBe(false)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'stopped', tier: 'code', wakeOnVisit: false })

    await reviveEnv(session.id)
    expect(dbVolumes.cloned).toEqual(['knecht-base-1'])
    expect(dbVolumes.restored).toEqual([])
    expect(sandbox.commands(session.id).filter(c => c === 'bash -lc composer install' || c === 'bash -lc npm ci')).toEqual(['bash -lc composer install', 'bash -lc npm ci'])
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'preview' })
  })

  it('leaves the running preview and its database as they were when it is cancelled while the dump imports', async () => {
    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const project = makeProject({ dbDumpPath: '/uploads/project.sql.gz' })
    const session = runningPreview(project)
    dbVolumes.whileBuilding = () => expect(cancelOperation(session.id)).toBe(true)
    await expect(dropPreview(session.id, () => {})).rejects.toBeInstanceOf(OperationCancelled)
    expect(dbVolumes.removed).toEqual([])
    expect(sandbox.isRunning(session.id)).toBe(true)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'preview', envOperation: null })
  })

  it('leaves the running preview and its database as they were when the base is not ready', async () => {
    const project = makeProject({ dbDumpPath: '/uploads/project.sql.gz' })
    const session = runningPreview(project)
    await expect(dropPreview(session.id, () => {})).rejects.toThrow('Dump import failed: boom')
    expect(dbVolumes.removed).toEqual([])
    expect(sandbox.isRunning(session.id)).toBe(true)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'preview' })
  })
})

describe('reviveEnv', () => {
  it('runs an up code session in its workspace and never starts ddev for it', async () => {
    const session = makeSession(makeProject())
    db.update(schema.sessions).set({ envState: 'up' }).where(eq(schema.sessions.id, session.id)).run()
    await reviveEnv(session.id)
    expect(workspace.running.has(session.id)).toBe(true)
    expect(sandbox.stacks.has(session.id)).toBe(false)
  })

  it.each(['up', 'stopped'] as const)('passes on what the workspace of an %s code session logs', async (envState) => {
    const session = makeSession(makeProject(), { envState })
    let log = ''
    await reviveEnv(session.id, text => log += text)
    expect(log).toContain('Workspace starts')
  })

  function sessionThatBooted(envState: 'up' | 'stopped') {
    const project = makeProject({ bootCommands: 'pnpm install' })
    const session = makeSession(project, { envState })
    const run = makeRun(project, [{ type: 'ddev-start', commands: 'pnpm run build' }], { sessionId: session.id })
    db.insert(schema.runSteps).values({ runId: run.id, stepIndex: 0, stepId: 'boot', type: 'ddev-start', status: 'success', params: { commands: 'pnpm run build' } }).run()
    return session
  }

  it.each(['up', 'stopped'] as const)('boots the lost preview of an %s code session that once had one', async (envState) => {
    const session = sessionThatBooted(envState)
    await reviveEnv(session.id)
    expect(sandbox.isRunning(session.id)).toBe(true)
    expect(workspace.running.has(session.id)).toBe(false)
    expectInOrder(sandbox.commands(session.id), ['bash -lc pnpm install', 'bash -lc pnpm run build'])
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'preview' })
  })

  it('boots a lost preview on the settings when its knecht.yaml is broken', async () => {
    const session = sessionThatBooted('stopped')
    const dir = sessionCheckoutDir(session.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'knecht.yaml'), 'bootcommands:\n  - composer install\n')
    await reviveEnv(session.id)
    expectInOrder(sandbox.commands(session.id), ['bash -lc pnpm install', 'bash -lc pnpm run build'])
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'preview' })
  })

  it('refuses a session without a checkout', async () => {
    const session = makeSession(makeProject())
    await expect(reviveEnv(session.id)).rejects.toThrow('no checkout')
    expect([...sandbox.events, ...workspace.events]).toEqual([])
  })
})

describe('reviveWithoutPreview', () => {
  it('keeps the lent workspace when the session was revived meanwhile', async () => {
    const session = makeSession(makeProject(), { envState: 'stopped' })
    await reviveWithoutPreview(session.id)
    await reviveEnv(session.id)
    await releaseWorkspace(session.id)
    expect(workspace.running.has(session.id)).toBe(true)
  })
})

describe('rebootEnv', () => {
  it.each(['archived', 'down'] as const)('refuses a session that is %s', async (envState) => {
    const session = makeSession(makeProject(), { envState })
    await expect(rebootEnv(session.id)).rejects.toThrow(`is ${envState}, so it cannot reboot`)
    expect(sandbox.stacks.has(session.id)).toBe(false)
  })
})

describe('cancelling an environment operation', () => {
  it('leaves a stopped preview stopped when its reboot is cancelled', async () => {
    const session = makeSession(makeProject(), { envState: 'stopped', tier: 'preview' })
    sandbox.around = async (event, apply) => {
      const result = await apply()
      if (event.op === 'start') {
        expect(cancelOperation(session.id)).toBe(true)
        expect(envTransition(session.id)).toBe('stopping')
      }
      return result
    }
    await expect(rebootEnv(session.id)).rejects.toBeInstanceOf(OperationCancelled)
    expect(sandbox.stacks.get(session.id)).toBe('stopped')
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'stopped', envOperation: null })
  })

  it('leaves a preview stopped, not up without a stack and not woken by the next visit, when its reboot fails', async () => {
    for (const envState of ['up', 'stopped'] as const) {
      const session = makeSession(makeProject(), { envState, tier: 'preview', wakeOnVisit: true })
      if (envState === 'up') sandbox.stacks.set(session.id, 'running')
      sandbox.around = async (event, apply) => {
        if (event.op === 'start') throw new Error('ddev start exited with code 1')
        return apply()
      }
      await expect(rebootEnv(session.id)).rejects.toThrow('ddev start exited with code 1')
      expect(sandbox.isRunning(session.id)).toBe(false)
      expect(getSessionRow(session.id)).toMatchObject({ envState: 'stopped', tier: 'preview', wakeOnVisit: false })
    }
  })

  it('stops a reboot when its caller cancels, like a cancel from the dashboard', async () => {
    const session = makeSession(makeProject(), { envState: 'up', tier: 'preview' })
    sandbox.stacks.set(session.id, 'running')
    const caller = new AbortController()
    sandbox.around = async (event, apply) => {
      const result = await apply()
      if (event.op === 'start') caller.abort()
      return result
    }
    await expect(rebootEnv(session.id, () => {}, caller.signal)).rejects.toThrow()
    expect(sandbox.stacks.get(session.id)).toBe('stopped')
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'stopped', envOperation: null, wakeOnVisit: true })
  })

  it('cancels nothing that cannot be rolled back', async () => {
    const session = makeSession(makeProject(), { envState: 'up', tier: 'preview' })
    sandbox.stacks.set(session.id, 'running')
    let cancelled: boolean | undefined
    sandbox.around = async (event, apply) => {
      if (event.op === 'stop') cancelled = cancelOperation(session.id)
      return apply()
    }
    await stopEnv(session.id)
    expect(cancelled).toBe(false)
    expect(getSessionRow(session.id).envState).toBe('stopped')
  })
})

describe('deleteEnv', () => {
  it('tears the session down only after the boot under way wound down', async () => {
    const session = freshSession(makeProject())
    mkdirSync(sessionArchiveDir(session.id), { recursive: true })
    const cancel = new AbortController()
    let deleted: Promise<void> | undefined
    sandbox.whenRun('bash -lc pnpm install', () => {
      cancel.abort()
      db.delete(schema.sessions).where(eq(schema.sessions.id, session.id)).run()
      deleted = deleteEnv(session.id)
    })
    await expect(inMailbox(session.id, 'booting', () => bootEnv(session.id, { projectCommands: 'pnpm install', signal: cancel.signal }))).rejects.toThrow()
    await deleted
    expectInOrder(sandbox.ops(session.id), ['stop', 'remove'])
    expect(sandbox.stacks.has(session.id)).toBe(false)
    expect(workspace.running.has(session.id)).toBe(false)
    expect(existsSync(sessionArchiveDir(session.id))).toBe(false)
  })

  it('aborts the boot under way, so it starts no further command', async () => {
    const session = freshSession(makeProject())
    let deleted: Promise<void> | undefined
    sandbox.whenRun('bash -lc pnpm install', () => {
      db.delete(schema.sessions).where(eq(schema.sessions.id, session.id)).run()
      deleted = deleteEnv(session.id)
    })
    await expect(inMailbox(session.id, 'booting', () => bootEnv(session.id, { projectCommands: 'pnpm install\npnpm run build' }))).rejects.toBeInstanceOf(SessionGone)
    await deleted
    expect(sandbox.commands()).not.toContain('bash -lc pnpm run build')
  })

  it('refuses what was queued before the delete and anything after it', async () => {
    const session = freshSession(makeProject())
    let release = () => {}
    const busy = inMailbox(session.id, 'rebooting', () => new Promise<void>((resolve) => {
      release = resolve
    }))
    await vi.waitFor(() => expect(envTransition(session.id)).toBe('rebooting'))
    const queued = reviveEnv(session.id)
    db.delete(schema.sessions).where(eq(schema.sessions.id, session.id)).run()
    const deleted = deleteEnv(session.id)
    release()
    await busy
    await expect(queued).rejects.toBeInstanceOf(SessionGone)
    await deleted
    await expect(reviveEnv(session.id)).rejects.toBeInstanceOf(SessionGone)
    expect(workspace.ops(session.id)).not.toContain('up')
  })
})

describe('archive and restore', () => {
  function git(dir: string, ...args: string[]) {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
  }

  function stoppedCheckout(gitignore: string, project = makeProject()) {
    const session = makeSession(project, { envState: 'stopped' })
    const dir = sessionCheckoutDir(session.id)
    mkdirSync(join(dir, 'vendor'), { recursive: true })
    execFileSync('git', ['init', '-q', dir])
    git(dir, 'config', 'user.email', 'test@knecht.test')
    git(dir, 'config', 'user.name', 'test')
    writeFileSync(join(dir, '.gitignore'), gitignore)
    writeFileSync(join(dir, 'tracked.txt'), 'v1\n')
    writeFileSync(join(dir, 'vendor', 'lib.php'), 'lib\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'unpushed')
    return { session, dir }
  }

  it('restores the checkout byte for byte without running anything the sandbox planted in .git', async () => {
    const { session, dir } = stoppedCheckout('/vendor\n')
    const head = git(dir, 'rev-parse', 'HEAD')
    writeFileSync(join(dir, 'tracked.txt'), 'v2 uncommitted\n')
    writeFileSync(join(dir, 'untracked.txt'), 'new\n')
    mkdirSync(join(dir, '.knecht'))
    writeFileSync(join(dir, '.knecht', 'state.json'), '{}')

    const marker = join(dir, '..', `planted-${session.id}`)
    const plant = `#!/bin/sh\necho ran >> ${marker}\n`
    writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), plant, { mode: 0o755 })
    writeFileSync(join(dir, '.git', 'fsmonitor'), plant, { mode: 0o755 })
    git(dir, 'config', 'core.fsmonitor', join(dir, '.git', 'fsmonitor'))
    git(dir, 'config', 'filter.planted.clean', `sh -c 'echo ran >> ${marker}; cat'`)
    writeFileSync(join(dir, '.gitattributes'), '* filter=planted\n')
    rmSync(marker, { force: true })

    await archiveEnv(session.id)
    expect(getSessionRow(session.id).envState).toBe('archived')
    expect(existsSync(dir)).toBe(false)

    await rehydrateEnv(session.id)
    expect(existsSync(marker)).toBe(false)
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('v2 uncommitted\n')
    expect(readFileSync(join(dir, 'untracked.txt'), 'utf8')).toBe('new\n')
    expect(readFileSync(join(dir, '.knecht', 'state.json'), 'utf8')).toBe('{}')
    expect(existsSync(join(dir, 'vendor'))).toBe(false)
    expect(git(dir, '-c', 'core.fsmonitor=false', 'rev-parse', 'HEAD')).toBe(head)
  })

  it('serves others while a big checkout is removed, and a restore asked for meanwhile waits for it', async () => {
    const { session, dir } = stoppedCheckout('/vendor\n/node_modules\n')
    const packages = 150
    for (let p = 0; p < packages; p++) {
      const pkg = join(dir, 'node_modules', `p${p}`)
      mkdirSync(pkg, { recursive: true })
      for (let f = 0; f < 30; f++) writeFileSync(join(pkg, `${f}.js`), '')
    }
    const archived = archiveEnv(session.id)
    // Only reachable while the removal runs outside the event loop.
    await vi.waitFor(() => {
      const left = readdirSync(join(dir, 'node_modules')).length
      expect(left).toBeGreaterThan(0)
      expect(left).toBeLessThan(packages)
    }, { interval: 1, timeout: 20_000 })
    const restored = reviveEnv(session.id)
    await archived
    await restored
    expect(getSessionRow(session.id).envState).toBe('up')
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('v1\n')
    expect(existsSync(join(dir, 'node_modules'))).toBe(false)
  })

  it('restores a preview on the settings when its knecht.yaml is broken', async () => {
    const project = makeProject({ bootCommands: 'pnpm install' })
    const { session, dir } = stoppedCheckout('/vendor\n', project)
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    const run = makeRun(project, [{ type: 'ddev-start' }], { sessionId: session.id })
    db.insert(schema.runSteps).values({ runId: run.id, stepIndex: 0, stepId: 'boot', type: 'ddev-start', status: 'success', params: {} }).run()
    writeFileSync(join(dir, 'knecht.yaml'), 'bootcommands:\n  - composer install\n')
    await archiveEnv(session.id)
    await rehydrateEnv(session.id)
    expect(sandbox.commands(session.id)).toContain('bash -lc pnpm install')
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', tier: 'preview' })
  })

  it('keeps a vendor folder that git tracks even when .gitignore lists it', async () => {
    const { session, dir } = stoppedCheckout('/vendor\n')
    git(dir, 'add', '-f', 'vendor/lib.php')
    git(dir, 'commit', '-qm', 'vendor')
    // An intent-to-add entry carries the extended flags, which shift where the next path starts.
    writeFileSync(join(dir, 'later.txt'), 'later\n')
    git(dir, 'add', '-N', 'later.txt')
    await archiveEnv(session.id)
    await rehydrateEnv(session.id)
    expect(readFileSync(join(dir, 'vendor', 'lib.php'), 'utf8')).toBe('lib\n')
  })

  it('keeps the files of a dependency folder that .gitignore ignores only in part', async () => {
    const { session, dir } = stoppedCheckout('/node_modules/.cache\n')
    mkdirSync(join(dir, 'node_modules', '.cache'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'patched.js'), 'mine\n')
    await archiveEnv(session.id)
    await rehydrateEnv(session.id)
    expect(readFileSync(join(dir, 'node_modules', 'patched.js'), 'utf8')).toBe('mine\n')
  })

  it('drops the ignored dependency folders git tracks nothing in, and only those', async () => {
    const { session, dir } = stoppedCheckout('/vendor\nnode_modules/*\n')
    for (const name of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(dir, name), `${name}\n`)
    git(dir, 'add', '-A')
    writeFileSync(join(dir, 'd.txt'), 'd\n')
    git(dir, 'add', '-f', 'vendor/lib.php')
    git(dir, 'commit', '-qm', 'more')
    git(dir, 'add', '-N', 'd.txt')
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), '')
    await archiveEnv(session.id)
    await rehydrateEnv(session.id)
    expect(readFileSync(join(dir, 'vendor', 'lib.php'), 'utf8')).toBe('lib\n')
    expect(existsSync(join(dir, 'node_modules'))).toBe(false)
  })

  it('keeps an ignored vendor folder when it cannot read which files git tracks', async () => {
    const { session, dir } = stoppedCheckout('/vendor\n')
    git(dir, 'update-index', '--index-version', '4')
    await archiveEnv(session.id)
    await rehydrateEnv(session.id)
    expect(readFileSync(join(dir, 'vendor', 'lib.php'), 'utf8')).toBe('lib\n')
  })

  it('wakes an archived session on a visit unless it was archived by hand', async () => {
    const automatic = stoppedCheckout('').session
    const byHand = stoppedCheckout('').session
    db.update(schema.sessions).set({ wakeOnVisit: true }).where(inArray(schema.sessions.id, [automatic.id, byHand.id])).run()
    await archiveEnv(automatic.id)
    await archiveEnv(byHand.id, { byHand: true })
    expect(getSessionRow(automatic.id)).toMatchObject({ envState: 'archived', wakeOnVisit: true })
    expect(getSessionRow(byHand.id)).toMatchObject({ envState: 'archived', wakeOnVisit: false })
  })

  it.each([
    { from: 'its archived volume', dump: true, volume: 'db-mariadb.tar.gz', base: false },
    { from: 'the project\'s base', dump: true, volume: null, base: true },
    { from: 'nowhere when the project has no dump', dump: false, volume: null, base: false },
  ])('restores the database of an archived preview from $from', async ({ dump, volume, base }) => {
    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const { session } = stoppedCheckout('', makeProject({ dbDumpPath: dump ? '/uploads/project.sql.gz' : null }))
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    await archiveEnv(session.id)
    const archiveDir = sessionArchiveDir(session.id)
    if (volume) writeFileSync(join(archiveDir, volume), '')

    await rehydrateEnv(session.id)

    expect(dbVolumes.restored).toEqual(volume ? [join(archiveDir, volume)] : [])
    expect(dbVolumes.cloned).toEqual(base ? ['knecht-base-1'] : [])
    expect(sandbox.commands(session.id).filter(c => c.startsWith('ddev import-db'))).toEqual([])
  })

  it('says so when an archived preview holds its database only as a db.sql.gz, which is no longer restored', async () => {
    dbVolumes.base = { volume: 'knecht-base-1', database: 'mariadb:11.8' }
    const { session } = stoppedCheckout('', makeProject({ dbDumpPath: '/uploads/project.sql.gz' }))
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    await archiveEnv(session.id)
    writeFileSync(join(sessionArchiveDir(session.id), 'db.sql.gz'), '')
    const log: string[] = []

    await rehydrateEnv(session.id, text => log.push(text))

    expect(log.join('')).toContain('Archived db.sql.gz is no longer restored')
    expect(dbVolumes.cloned).toEqual(['knecht-base-1'])
  })

  it('fails the restore with the import\'s error when the project\'s base cannot be used', async () => {
    const { session } = stoppedCheckout('', makeProject({ dbDumpPath: '/uploads/project.sql.gz' }))
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    await archiveEnv(session.id)
    await expect(rehydrateEnv(session.id)).rejects.toThrow('Dump import failed: boom')
    expect(sandbox.ops(session.id)).not.toContain('start')
  })

  it('puts a cancelled restore back to archived and keeps the archive', async () => {
    const { session, dir } = stoppedCheckout('')
    db.update(schema.sessions).set({ tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    await archiveEnv(session.id)
    sandbox.around = async (event, apply) => {
      if (event.op === 'start') {
        sandbox.around = null
        cancelOperation(session.id)
      }
      return apply()
    }
    await expect(rehydrateEnv(session.id)).rejects.toBeInstanceOf(OperationCancelled)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'archived', envOperation: null })
    expect(existsSync(dir)).toBe(false)
    expect(existsSync(join(sessionArchiveDir(session.id), 'checkout.tar.gz'))).toBe(true)
    await rehydrateEnv(session.id)
    expect(getSessionRow(session.id).envState).toBe('up')
  })

  it('keeps the archive intact when a tar from before a daemon restart still writes', async () => {
    const { session } = stoppedCheckout('')
    const archiveDir = sessionArchiveDir(session.id)
    mkdirSync(archiveDir, { recursive: true })
    const orphan = openSync(join(archiveDir, 'checkout.tar.gz.partial'), 'w')
    writeSync(orphan, Buffer.alloc(1_000_000))
    await archiveEnv(session.id)
    const archive = readFileSync(join(archiveDir, 'checkout.tar.gz'))
    writeSync(orphan, 'the rest of the old tar')
    closeSync(orphan)
    expect(readFileSync(join(archiveDir, 'checkout.tar.gz'))).toEqual(archive)
    expect(readdirSync(archiveDir).filter(name => name.endsWith('.partial'))).toEqual([])
  })

  it('leaves out the dependency and cache dirs the .gitignore ignores, in any pattern style', async () => {
    const { session, dir } = stoppedCheckout('/node_modules/*\nweb/cpresources/\n/storage\n/web/uploads\nconfig/license.key\n.env\n')
    for (const path of ['node_modules/pkg/index.js', 'web/cpresources/a.css', 'storage/runtime/x', 'storage/backups/db.sql', 'web/uploads/logo.png', 'config/license.key', '.env']) {
      mkdirSync(join(dir, path, '..'), { recursive: true })
      writeFileSync(join(dir, path), 'x\n')
    }
    await archiveEnv(session.id)
    await rehydrateEnv(session.id)
    expect(existsSync(join(dir, 'node_modules', 'pkg'))).toBe(false)
    expect(existsSync(join(dir, 'web', 'cpresources'))).toBe(false)
    expect(existsSync(join(dir, 'storage', 'runtime'))).toBe(false)
    for (const path of ['storage/backups/db.sql', 'web/uploads/logo.png', 'config/license.key', '.env']) {
      expect(readFileSync(join(dir, path), 'utf8')).toBe('x\n')
    }
  })

  it('restores again over a write-protected folder that a failed restore unpacked', async () => {
    const { session, dir } = stoppedCheckout('')
    const settings = join(dir, 'web', 'sites', 'default')
    mkdirSync(settings, { recursive: true })
    writeFileSync(join(settings, 'settings.php'), 'x\n', { mode: 0o444 })
    chmodSync(settings, 0o555)
    await archiveEnv(session.id)
    expect(existsSync(dir)).toBe(false)

    workspace.around = async () => {
      throw new Error('no workspace')
    }
    await expect(rehydrateEnv(session.id)).rejects.toThrow('no workspace')
    workspace.around = null
    await rehydrateEnv(session.id)
    expect(getSessionRow(session.id).envState).toBe('up')
    expect(readFileSync(join(settings, 'settings.php'), 'utf8')).toBe('x\n')
  })

  it('restores an archive in the earlier .git-plus-patch format inside the workspace', async () => {
    const { session, dir } = stoppedCheckout('')
    const head = git(dir, 'rev-parse', 'HEAD')
    writeFileSync(join(dir, 'tracked.txt'), 'v2 uncommitted\n')
    writeFileSync(join(dir, 'untracked.txt'), 'new\n')
    git(dir, 'add', '-A')
    const archiveDir = sessionArchiveDir(session.id)
    mkdirSync(archiveDir, { recursive: true })
    execFileSync('tar', ['-czf', join(archiveDir, 'git.tar.gz'), '-C', dir, '.git'])
    writeFileSync(join(archiveDir, 'checkout.patch'), execFileSync('git', ['-C', dir, 'diff', '--cached', '--binary'], { encoding: 'utf8' }))
    rmSync(dir, { recursive: true })
    db.update(schema.sessions).set({ envState: 'archived' }).where(eq(schema.sessions.id, session.id)).run()

    await rehydrateEnv(session.id)
    // A retry must not apply the patch twice.
    db.update(schema.sessions).set({ envState: 'archived' }).where(eq(schema.sessions.id, session.id)).run()
    await rehydrateEnv(session.id)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('v2 uncommitted\n')
    expect(readFileSync(join(dir, 'untracked.txt'), 'utf8')).toBe('new\n')
    expect(workspace.events).toContainEqual({ op: 'run', sessionId: session.id, command: 'git reset --hard' })
    expect(getSessionRow(session.id).envState).toBe('up')
  })

  it('keeps the checkout and the session stopped when the snapshot fails', async () => {
    const { session, dir } = stoppedCheckout('')
    mkdirSync(join(sessionArchiveDir(session.id), '..'), { recursive: true })
    writeFileSync(sessionArchiveDir(session.id), 'not a directory')
    await expect(archiveEnv(session.id)).rejects.toThrow()
    expect(getSessionRow(session.id).envState).toBe('stopped')
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('v1\n')
    rmSync(sessionArchiveDir(session.id))
  })

  it('starts fresh and says so when the archive is gone and the branch never reached origin', async () => {
    origin.url = remoteWithMain()
    const session = makeSession(makeProject(), { envState: 'archived', branch: 'never-pushed' })
    const log: string[] = []
    await rehydrateEnv(session.id, text => log.push(text))
    const dir = sessionCheckoutDir(session.id)
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('never-pushed')
    expect(log.join('')).toContain('archived state of this session is gone')
    expect(getSessionRow(session.id).envState).toBe('up')
  })
})

describe('retention', () => {
  const DAY = 86_400_000

  afterEach(() => {
    updateSettings({ previewRetentionDays: 7, archiveRetentionDays: 30 })
  })

  function stoppedSession(daysUnused: number) {
    const session = makeSession(makeProject(), { envState: 'stopped' })
    const dir = sessionCheckoutDir(session.id)
    mkdirSync(dir, { recursive: true })
    execFileSync('git', ['init', '-q', dir])
    unused(session.id, daysUnused)
    return session
  }

  function unused(sessionId: number, days: number) {
    db.update(schema.sessions).set({ previewLastSeen: new Date(Date.now() - days * DAY) }).where(eq(schema.sessions.id, sessionId)).run()
  }

  it('archives a stopped session once it was unused for longer than the preview retention', async () => {
    updateSettings({ previewRetentionDays: 7 })
    const stale = stoppedSession(8)
    const recent = stoppedSession(6)
    await archiveStaleEnvs()
    expect(getSessionRow(stale.id).envState).toBe('archived')
    expect(getSessionRow(recent.id).envState).toBe('stopped')
  })

  it('archives nothing while the preview retention is off', async () => {
    updateSettings({ previewRetentionDays: 0 })
    const session = stoppedSession(400)
    await archiveStaleEnvs()
    expect(getSessionRow(session.id).envState).toBe('stopped')
  })

  it('deletes an archive older than the archive retention and tells when it will', async () => {
    updateSettings({ archiveRetentionDays: 30 })
    const expired = stoppedSession(0)
    const kept = stoppedSession(0)
    await archiveEnv(expired.id)
    await archiveEnv(kept.id)
    unused(expired.id, 31)
    unused(kept.id, 29)
    expect(archiveExpiresAt(kept.id)).toEqual(new Date(getSessionRow(kept.id).previewLastSeen!.getTime() + 30 * DAY))
    expect(archiveExpiresAt(stoppedSession(40).id)).toBeNull()

    await reapExpiredArchives()

    expect(getSessionRow(expired.id)).toMatchObject({ envState: 'down', tier: 'code' })
    expect(existsSync(sessionArchiveDir(expired.id))).toBe(false)
    expect(getSessionRow(kept.id).envState).toBe('archived')
    expect(existsSync(join(sessionArchiveDir(kept.id), 'checkout.tar.gz'))).toBe(true)
  })

  it('keeps every archive while the archive retention is off', async () => {
    updateSettings({ archiveRetentionDays: 0 })
    const session = stoppedSession(0)
    await archiveEnv(session.id)
    unused(session.id, 400)
    expect(archiveExpiresAt(session.id)).toBeNull()
    await reapExpiredArchives()
    expect(getSessionRow(session.id).envState).toBe('archived')
  })
})

describe('stopEnv', () => {
  it('keeps a preview stopped by hand from waking on a visit until it is up again', async () => {
    const session = makeSession(makeProject())
    db.update(schema.sessions).set({ envState: 'up', tier: 'preview' }).where(eq(schema.sessions.id, session.id)).run()
    await stopEnv(session.id)
    expect(getSessionRow(session.id).wakeOnVisit).toBe(true)

    await reviveEnv(session.id)
    await stopEnv(session.id, { byHand: true })
    expect(getSessionRow(session.id).wakeOnVisit).toBe(false)

    await reviveEnv(session.id)
    expect(getSessionRow(session.id)).toMatchObject({ envState: 'up', wakeOnVisit: true })
  })
})

describe('archiveEnv', () => {
  it('still marks the session archived if compressing its run logs fails', async () => {
    const project = makeProject()
    const session = makeSession(project, { envState: 'stopped' })
    const run = makeRun(project, [], { sessionId: session.id, status: 'success' })
    appendRunLog(run.id, 'build output\n')
    const blocker = runLogArchivePath(run.id)
    mkdirSync(blocker, { recursive: true })
    writeFileSync(join(blocker, 'keep'), '')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await archiveEnv(session.id)
      expect(getSessionRow(session.id).envState).toBe('archived')
      expect(readRunLog(run.id, 0)).toEqual({ text: 'build output\n', end: 13 })
      expect(error).toHaveBeenCalled()
    }
    finally {
      error.mockRestore()
      rmSync(blocker, { recursive: true, force: true })
    }
  })
})
