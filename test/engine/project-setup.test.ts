import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EventHandler } from 'h3'
import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageFacts } from '#server/daemon/page-check'
import type { Project } from '#server/db/schema'
import type { ProjectSetup } from '#shared/utils/setup'
import { attachTestObject, getSessionRow, makeProject } from '../helpers/db'
import { git, remoteWithMain } from '../helpers/git-remote'
import { callRoute } from '../helpers/routes'
import { sandbox } from '../helpers/fakes/sandbox'
import { workspace } from '../helpers/fakes/workspace'

// The whole setup as the dashboard and the agent drive it, on a real git checkout. Fakes: docker, the model, GitHub, the browser, and the copy of a database.
vi.mock('#server/daemon/dispatcher', () => import('../helpers/fakes/dispatcher').then(m => m.module))
vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/dev-server', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/dev-server')>(),
  waitForDevServer: async () => {},
}))
vi.mock('#server/daemon/web-container', () => ({ webContainerFailure: async () => '' }))
vi.mock('#server/utils/favicon', async importOriginal => ({
  ...await importOriginal<typeof import('#server/utils/favicon')>(),
  detectPreviewFavicon: async () => {},
}))
vi.mock('#server/utils/member-session', () => {
  const member = async () => ({ id: 1, login: 'ann' })
  return { sessionMember: member, requireMember: member }
})
const GOOD_PAGE: PageFacts = { status: 200, url: 'http://web/', title: 'Shop', images: { total: 0, broken: 0 }, assets: [], scriptErrors: [], containerOnly: [], links: [] }
const browser = vi.hoisted(() => ({ sees: null as unknown }))
vi.mock('#server/daemon/page-check', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/page-check')>(),
  lookAtStartPage: async () => browser.sees,
}))
const database = vi.hoisted(() => ({ save: async (_sessionId: number) => {}, removed: [] as number[] }))
vi.mock('#server/daemon/db-base', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/db-base')>(),
  replaceDbBaseWithSession: (sessionId: number) => database.save(sessionId),
  removeDbVolumes: async (sessionId: number) => {
    database.removed.push(sessionId)
  },
  cloneDbBase: async () => {},
  sessionDbBase: async () => ({ volume: 'knecht-base-1', database: 'mysql:8.0' }),
}))
const agent = vi.hoisted(() => ({ message: '', during: async () => {} }))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  runFollowupPrompt: async (rt: { sandbox: { ensureUp: () => Promise<void> } }, message: string) => {
    await rt.sandbox.ensureUp()
    agent.message = message
    await agent.during()
    return 'agent reply'
  },
}))

const { db, schema } = await import('#server/db')
const { startFollowup } = await import('#server/daemon/followups')
const { bridgeToken } = await import('#server/utils/agent-bridge')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const { requireProject } = await import('#server/stores/projects')
const load = (module: Promise<{ default: EventHandler }>) => module.then(m => m.default)
const startRoute = await load(import('#server/api/projects/[id]/setup/index.post'))
const viewRoute = await load(import('#server/api/projects/[id]/setup/index.get'))
const saveRoute = await load(import('#server/api/projects/[id]/setup/save.post'))
const skipRoute = await load(import('#server/api/projects/[id]/setup/index.delete'))
const answerRoute = await load(import('#server/api/sessions/[id]/answers.post'))
const bridgeRoute = await load(import('#server/routes/agent-bridge.post'))

const onId = (handler: EventHandler, id: number, body: object = {}) => callRoute(handler, { route: '/:id', path: `/${id}`, body })
const view = async (project: Project) =>
  (await callRoute(viewRoute, { method: 'GET', route: '/:id', path: `/${project.id}` })).json as ProjectSetup

const CONFIG = 'bootCommands:\n  - composer install\ndevServer:\n  command: npm run dev\n  port: 3000\n'
const RAN_INSTALL = 'bash -lc composer install'

// Up to where the agent's first turn is queued. The checkout is what a clone of the repo would be.
async function inSetup(values: Partial<Project> = {}, repo: Record<string, string> = {}) {
  const project = makeProject({ setup: { sessionId: null }, ...values })
  expect((await onId(startRoute, project.id)).status).toBe(200)
  const { sessionId } = await view(project)
  const dir = sessionCheckoutDir(sessionId)
  const write = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      writeFileSync(join(dir, file), text)
    }
  }
  write({ '.gitignore': '/vendor/\n', 'index.php': 'old\n', ...repo })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'test@knecht.test')
  git(dir, 'config', 'user.name', 'test')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'init')
  db.update(schema.runs).set({ status: 'success', startSha: git(dir, 'rev-parse', 'HEAD') }).where(eq(schema.runs.sessionId, sessionId)).run()
  db.update(schema.sessions).set({ envState: 'up', tier: 'code' }).where(eq(schema.sessions.id, sessionId)).run()
  workspace.running.add(sessionId)

  // Runs the way the containers see the checkout: with the persistent folder over the files of the repository.
  let volume: { folder: string, data: string } | null = null
  const inContainer = <T>(run: () => T): T => {
    if (!volume) return run()
    const { folder, data } = volume
    renameSync(folder, `${data}-covered`)
    renameSync(data, folder)
    try {
      return run()
    }
    finally {
      renameSync(folder, data)
      renameSync(`${data}-covered`, folder)
    }
  }
  const persist = (path: string) => {
    volume = { folder: join(dir, path), data: `${dir}-volume` }
    cpSync(volume.folder, volume.data, { recursive: true })
  }
  sandbox.output = ([command, ...args]) => command === 'git' || args.some(a => a.includes('git write-tree'))
    ? inContainer(() => execFileSync(command!, args, { cwd: dir, encoding: 'utf8' }))
    : ''

  const bridge = (body: object) => callRoute(bridgeRoute, { body, headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) } })
  const queued = () => db.select().from(schema.followups).where(eq(schema.followups.sessionId, sessionId)).orderBy(asc(schema.followups.id)).all().filter(t => t.status === 'queued')
  // What the dispatcher does with the oldest turn. The agent has a conversation from its first one on.
  const turn = async (during: () => Promise<void> = async () => {}) => {
    // A failing expectation in there would only fail the turn.
    let failed: unknown
    agent.during = () => during().catch((e) => {
      failed = e
    })
    await startFollowup(queued()[0]!.id)
    if (failed) throw failed
    db.update(schema.sessions).set({ agentSessionId: 'conversation' }).where(eq(schema.sessions.id, sessionId)).run()
  }
  const opensPage = () => {
    const { id } = db.select().from(schema.followups).where(eq(schema.followups.sessionId, sessionId)).orderBy(asc(schema.followups.id)).all().at(-1)!
    db.insert(schema.agentItems).values({ sessionId, followupId: id, seq: 99, type: 'tool', text: 'execute', status: 'completed', input: { code: 'await tools["knecht-browser"].browser_navigate({ url })' } }).run()
  }
  const check = (options: object = {}) => bridge({ op: 'setup-check', emptyDatabase: true, ...options })
  return { project, sessionId, dir, write, bridge, queued, turn, opensPage, check, persist, inContainer }
}

// Until a check of what the agent wrote passed.
async function checked(files: Record<string, string>, values: Partial<Project> = {}, repo: Record<string, string> = {}) {
  const s = await inSetup(values, repo)
  await s.turn(async () => {
    s.write(files)
    git(s.dir, 'add', '-A')
    expect((await s.check()).status).toBe(200)
  })
  return s
}

beforeEach(() => {
  browser.sees = GOOD_PAGE
  database.save = async () => {}
  database.removed = []
})

describe('the first turn', () => {
  it('starts in running containers in which nothing was installed yet, and the user sees it work', async () => {
    const { project, sessionId, turn } = await inSetup({ bootCommands: 'composer install' })
    expect(await view(project)).toMatchObject({ status: 'working', turns: [{ action: 'start', status: 'queued' }] })
    await turn(async () => {
      expect(sandbox.isRunning(sessionId)).toBe(true)
      expect(sandbox.commands(sessionId)).not.toContain(RAN_INSTALL)
    })
    expect(agent.message).toContain('Set up this project')
    expect(agent.message).toContain('- composer install')
    // It ended without a check or a question.
    expect(await view(project)).toMatchObject({ status: 'stopped', turns: [{ boot: { status: 'success' }, status: 'success' }] })
  })

  it('shows the page once the agent has opened it, since the containers run long before', async () => {
    const { project, turn, opensPage } = await inSetup()
    await turn(async () => {
      expect((await view(project)).preview.online).toBe(false)
      opensPage()
      expect((await view(project)).preview.online).toBe(true)
    })
  })

  it('hides the page again after another start, until the agent has opened it there', async () => {
    const { project, turn, opensPage } = await inSetup()
    await turn(async () => opensPage())
    await onId(startRoute, project.id)
    await turn(async () => {
      expect((await view(project)).preview.online).toBe(false)
      opensPage()
      expect((await view(project)).preview.online).toBe(true)
    })
  })

  it('shows what the agent runs, and drops its request to answer once that is done', async () => {
    const { project, sessionId, turn, bridge } = await inSetup()
    await turn(async () => {
      expect((await bridge({ op: 'ask-env', key: 'APP_KEY', reason: 'the app needs it' })).status).toBe(200)
      const { id } = db.select().from(schema.followups).where(eq(schema.followups.sessionId, sessionId)).get()!
      db.insert(schema.agentItems).values([
        { sessionId, followupId: id, seq: 90, type: 'tool', kind: 'execute', text: 'composer install', input: { command: 'composer install\nnpm ci' }, status: 'completed' },
        { sessionId, followupId: id, seq: 91, type: 'tool', kind: 'read', text: 'index.php', status: 'completed' },
        { sessionId, followupId: id, seq: 92, type: 'tool', kind: 'execute', text: 'shell', status: 'pending' },
        { sessionId, followupId: id, seq: 93, type: 'message', text: 'Please answer the question.' },
      ]).run()
    })
    const waiting = await view(project)
    expect(waiting).toMatchObject({ status: 'waiting', turns: [{ doing: 'composer install', text: 'Please answer the question.' }] })
    await onId(answerRoute, sessionId, { answers: [{ id: waiting.requests[0]!.id, value: 'abc' }] })
    expect(await view(project)).toMatchObject({ status: 'working', turns: [{ text: null }, { status: 'queued' }] })
  })
})

describe('the check', () => {
  it('boots with the uncommitted changes, but without what a new session would not have', async () => {
    const s = await inSetup()
    await s.turn(async () => {
      s.write({ 'knecht.yaml': CONFIG, 'index.php': 'new\n', 'vendor/autoload.php': 'left over\n', '.knecht/state': 'kept\n' })
      await s.check()
    })
    sandbox.whenRun(RAN_INSTALL, () => {
      expect(existsSync(join(s.dir, 'vendor'))).toBe(false)
      expect(existsSync(join(s.dir, '.knecht/state'))).toBe(true)
      expect(readFileSync(join(s.dir, 'index.php'), 'utf8')).toBe('new\n')
    })
    await s.turn(async () => {
      expect((await view(s.project)).preview.online).toBe(true)
    })
    expect(sandbox.commands(s.sessionId)).toContain(RAN_INSTALL)
    expect(agent.message).toContain('"title": "Shop"')
  })

  it.each([
    ['a boot command fails', () => sandbox.failing.add(RAN_INSTALL), '\'composer install\' exited with code 1'],
    ['the page is broken', () => browser.sees = { ...GOOD_PAGE, status: 500 }, 'HTTP 500'],
  ])('leaves the containers to the agent when %s', async (_, fail, reason) => {
    const s = await checked({ 'knecht.yaml': CONFIG })
    fail()
    await s.turn(async () => {
      expect(sandbox.isRunning(s.sessionId)).toBe(true)
      expect((await view(s.project)).preview.online).toBe(false)
      expect((await s.bridge({ op: 'setup-done' })).status).toBe(400)
      // It fixes the cause and tries again from there.
      expect((await s.check()).status).toBe(200)
    })
    expect(agent.message).toContain(reason)
    expect(s.queued()).toMatchObject([{ previewAction: 'check' }])
  })

  it.each([
    ['a file git does not know', { 'new.php': 'x' }, {}, 'new.php'],
    ['a broken knecht.yaml', { 'knecht.yaml': 'devServer: many\n' }, {}, 'knecht.yaml'],
    ['no page to show', { 'knecht.yaml': 'bootCommands:\n  - composer install\n' }, {}, 'devServer'],
    ['a database nobody saved', { 'knecht.yaml': `${CONFIG}stack:\n  database: mysql:8.0\n` }, { emptyDatabase: false }, 'knecht-ask database'],
  ])('is refused with %s, before it costs a boot', async (_, files, options, reason) => {
    const s = await inSetup({ devServer: 'bootCommands' in files ? null : undefined })
    await s.turn(async () => {
      s.write({ ...('knecht.yaml' in files ? {} : { 'knecht.yaml': CONFIG }), ...files })
      const res = await s.check(options)
      expect(res.status).toBe(400)
      expect(res.text).toContain(reason)
    })
    expect(s.queued()).toEqual([])
  })

  it('does not bother the agent with files the containers write on their own', async () => {
    const s = await inSetup()
    s.write({ '.ddev/config.yaml': 'type: craftcms\n' })
    git(s.dir, 'add', '-A')
    s.write({ '.ddev/.env.web': 'CRAFT_DB_SERVER=db\n' })
    await s.turn(async () => {
      s.write({ 'knecht.yaml': CONFIG })
      expect((await s.check()).status).toBe(200)
    })
  })

  it('does not lose the dev server of the settings by accident', async () => {
    const s = await inSetup({ devServer: 'npm run dev', previewPort: 3000 })
    await s.turn(async () => {
      s.write({ '.ddev/config.yaml': 'name: shop\ntype: php\n', 'knecht.yaml': 'bootCommands:\n  - ddev composer install\n' })
      git(s.dir, 'add', '-A')
      const refused = await s.check()
      expect(refused.status).toBe(400)
      expect(refused.text).toContain('npm run dev')
      expect((await s.check({ withoutDevServer: true })).status).toBe(200)
    })
  })

  it('names the changes the user has to merge, so that needless ones can go', async () => {
    const s = await inSetup()
    await s.turn(async () => {
      s.write({ 'knecht.yaml': CONFIG, 'index.php': 'new\n' })
      expect((await s.check()).text).toContain('index.php')
    })
    const settingsOnly = await inSetup()
    await settingsOnly.turn(async () => {
      settingsOnly.write({ 'knecht.yaml': CONFIG })
      expect((await settingsOnly.check()).text).not.toContain('merge')
    })
  })
})

describe('the database', () => {
  it('is saved by the user\'s click before the check removes it, and the check follows on its own', async () => {
    const s = await inSetup()
    await s.turn(async () => {
      s.write({ 'knecht.yaml': `${CONFIG}stack:\n  database: mysql:8.0\n` })
      await s.bridge({ op: 'ask', kind: 'database', text: 'New site, login admin / admin123' })
      expect((await s.check()).status).toBe(400)
    })
    const { status, requests } = await view(s.project)
    expect(status).toBe('waiting')
    expect(requests).toMatchObject([{ kind: 'database', text: 'New site, login admin / admin123' }])

    const saved: boolean[] = []
    database.save = async (sessionId) => {
      saved.push(sandbox.isRunning(sessionId))
    }
    expect((await onId(answerRoute, s.sessionId, { answers: [{ id: requests[0]!.id, value: 'save' }] })).status).toBe(200)
    await s.turn(async () => {
      expect((await s.bridge({ op: 'setup-done' })).status).toBe(200)
    })
    expect(saved).toEqual([true])
    expect(await view(s.project)).toMatchObject({ status: 'done', settings: { database: 'mysql:8.0' } })
  })

  it('is not asked for while git does not know a file, and stays saved when one appears after the question', async () => {
    const s = await inSetup()
    const ask = () => s.bridge({ op: 'ask', kind: 'database', text: 'New site' })
    await s.turn(async () => {
      s.write({ 'knecht.yaml': `${CONFIG}stack:\n  database: mysql:8.0\n`, 'early.php': 'x' })
      expect((await ask()).text).toContain('early.php')
      git(s.dir, 'add', 'early.php')
      expect((await ask()).status).toBe(200)
      s.write({ 'late.php': 'x' })
    })
    let saved = 0
    database.save = async () => {
      saved++
    }
    const [request] = (await view(s.project)).requests
    await onId(answerRoute, s.sessionId, { answers: [{ id: request!.id, value: 'save' }] })
    await s.turn(async () => {
      expect(sandbox.isRunning(s.sessionId)).toBe(true)
      expect((await s.bridge({ op: 'setup-done' })).status).toBe(400)
    })
    expect(saved).toBe(1)
    expect(sandbox.commands(s.sessionId)).not.toContain(RAN_INSTALL)
    expect(agent.message).toContain('the database is saved, but git does not know these files: late.php')
  })
})

describe('the result', () => {
  it('is only shown when settings are enough, and saved as the user left them in the form', async () => {
    const s = await checked({ 'knecht.yaml': CONFIG })
    await s.turn(async () => {
      expect((await s.bridge({ op: 'setup-done' })).status).toBe(200)
    })
    const found = { bootCommands: 'composer install', devServer: 'npm run dev', previewPort: 3000 }
    expect(await view(s.project)).toMatchObject({ status: 'done', settings: found, pullRequest: null })
    expect(requireProject(s.project.id).bootCommands).not.toBe(found.bootCommands)

    expect((await onId(saveRoute, s.project.id, { ...found, bootCommands: 'composer install --no-dev' })).status).toBe(200)
    expect(requireProject(s.project.id)).toMatchObject({ ...found, bootCommands: 'composer install --no-dev', setup: null })
  })

  it.each([
    ['the repository changed, without the settings in it', { 'knecht.yaml': CONFIG, 'index.php': 'new\n' }, {}, {}, ['index.php']],
    ['the agent changed the knecht.yaml of the repository', { 'knecht.yaml': CONFIG }, { 'knecht.yaml': 'bootCommands:\n  - npm ci\n' }, {}, ['knecht.yaml']],
    ['the boot itself changed and added files', { 'knecht.yaml': CONFIG }, {}, { 'index.php': 'written by the boot\n', 'new.php': 'written by the boot\n' }, ['index.php', 'new.php']],
  ])('is a pull request once %s', async (_, files, repo, booted, committed) => {
    const s = await checked(files, {}, repo)
    const done = () => s.bridge({ op: 'setup-done' })
    git(s.dir, 'remote', 'add', 'origin', remoteWithMain())
    sandbox.around = async (event, apply) => {
      if ('command' in event && event.command === RAN_INSTALL) s.write(booted)
      return apply()
    }
    await s.turn(async () => {
      const early = await done()
      expect(early.status).toBe(400)
      for (const file of committed) expect(early.text).toContain(file)
      git(s.dir, 'checkout', '-qb', 'knecht-setup')
      git(s.dir, 'add', '-A')
      git(s.dir, 'commit', '-qm', 'Set up Knecht')
      expect(git(s.dir, 'show', '--format=', '--name-only', 'HEAD').split('\n').filter(Boolean)).toEqual(committed)
      attachTestObject(s.sessionId, { integration: 'github', kind: 'pull_request', key: '7', title: 'Set up Knecht', url: 'https://github.test/pull/7' })
      expect((await done()).status).toBe(400)
      git(s.dir, 'push', '-q', 'origin', 'knecht-setup')
      expect((await done()).status).toBe(200)
    })
    expect(await view(s.project)).toMatchObject({ status: 'done', settings: { bootCommands: 'composer install', devServer: 'npm run dev' }, pullRequest: { url: 'https://github.test/pull/7', title: 'Set up Knecht' } })
  })

  it('counts a commit in a persistent folder, where the checkout keeps the old file', async () => {
    const s = await inSetup({}, { 'assets/.htaccess': 'old\n' })
    git(s.dir, 'remote', 'add', 'origin', remoteWithMain())
    s.persist('assets')
    await s.turn(async () => {
      s.write({ 'knecht.yaml': CONFIG })
      s.inContainer(() => {
        s.write({ 'assets/.htaccess': 'new\n', 'index.php': 'new\n' })
        git(s.dir, 'checkout', '-qb', 'knecht-setup')
        git(s.dir, 'commit', '-qam', 'Set up Knecht')
        git(s.dir, 'push', '-q', 'origin', 'knecht-setup')
      })
      attachTestObject(s.sessionId, { integration: 'github', kind: 'pull_request', key: '7', title: 'Set up Knecht', url: 'https://github.test/pull/7' })
      expect((await s.check()).status).toBe(200)
    })
    await s.turn(async () => {
      expect(readFileSync(join(s.dir, 'assets/.htaccess'), 'utf8')).toBe('old\n')
      expect((await s.bridge({ op: 'setup-done' })).status).toBe(200)
    })
  })

  it('tells the agent what its own browser hides, and leaves the decision to it', async () => {
    browser.sees = { ...GOOD_PAGE, containerOnly: ['http://0.0.0.0:8000/trees.jpg'] }
    const s = await checked({ 'knecht.yaml': CONFIG })
    await s.turn(async () => {
      expect((await s.bridge({ op: 'setup-done' })).status).toBe(200)
    })
    expect(agent.message).toContain('Warning: the page loads http://0.0.0.0:8000/trees.jpg')
  })

  it.each([
    ['a setting', { 'knecht.yaml': CONFIG.replace('composer install', 'composer update') }],
    ['a file the site needs', { 'config.php': 'new\n' }],
  ])('needs another check when the agent changes %s after it', async (_, files) => {
    const s = await checked({ 'knecht.yaml': CONFIG })
    await s.turn(async () => {
      s.write(files)
      const res = await s.bridge({ op: 'setup-done' })
      expect(res.status).toBe(400)
      expect(res.text).toContain('knecht-setup check')
    })
    expect(await view(s.project)).toMatchObject({ status: 'stopped' })
  })

  it('needs another check when the agent undoes what the boot changed', async () => {
    const s = await checked({ 'knecht.yaml': CONFIG })
    sandbox.whenRun(RAN_INSTALL, () => s.write({ 'index.php': 'written by the boot\n' }))
    await s.turn(async () => {
      git(s.dir, 'checkout', '--', 'index.php')
      const res = await s.bridge({ op: 'setup-done' })
      expect(res.status).toBe(400)
      expect(res.text).toContain('knecht-setup check')
    })
  })

  it('waits for the answer to what the agent asked after the check', async () => {
    const s = await checked({ 'knecht.yaml': `${CONFIG}stack:\n  database: mysql:8.0\n` })
    await s.turn(async () => {
      expect((await s.bridge({ op: 'ask', kind: 'database', text: 'New site' })).status).toBe(200)
      const res = await s.bridge({ op: 'setup-done' })
      expect(res.status).toBe(400)
      expect(res.text).toContain('the user still has to answer')
    })
    expect(await view(s.project)).toMatchObject({ status: 'waiting' })
  })

  it('turns off what the user had and the agent left out', async () => {
    const s = await checked({ 'knecht.yaml': 'devServer:\n  command: npm run dev\n  port: 3000\n' }, { bootCommands: 'composer install', nodeVersion: '18', urlMode: 'rewrite' })
    await s.turn(async () => {
      expect(sandbox.commands(s.sessionId)).not.toContain(RAN_INSTALL)
      expect((await s.bridge({ op: 'setup-done' })).status).toBe(200)
    })
    const { settings } = await view(s.project)
    const left = { devServer: 'npm run dev', previewPort: 3000, bootCommands: '', nodeVersion: null, urlMode: 'env' }
    expect(settings).toMatchObject(left)
    expect((await onId(saveRoute, s.project.id, settings)).status).toBe(200)
    expect(requireProject(s.project.id)).toMatchObject(left)
  })

  it('cannot be saved before the agent is done', async () => {
    const { project } = await checked({ 'knecht.yaml': CONFIG })
    expect((await onId(saveRoute, project.id, { bootCommands: 'true' })).status).toBe(409)
    expect(requireProject(project.id).setup).not.toBeNull()
  })
})

describe('the user', () => {
  it('writes to the agent with a file while the preview is stopped, and it gets both with the boot', async () => {
    const s = await inSetup()
    await s.turn()
    db.update(schema.sessions).set({ envState: 'stopped' }).where(eq(schema.sessions.id, s.sessionId)).run()
    const { runId } = db.select().from(schema.followups).where(eq(schema.followups.sessionId, s.sessionId)).get()!
    const { id } = db.insert(schema.followups).values({ sessionId: s.sessionId, runId, prompt: 'It should look like this', attachments: [{ name: 'shot.png', size: 2048, type: 'image/png' }] }).returning().get()
    await s.turn()
    expect(agent.message).toContain('Knecht booted the preview.')
    expect(agent.message).toContain('A user sent this follow-up request.')
    expect(agent.message).toContain(`/tmp/knecht-attachments/${id}/shot.png`)
  })

  it('changes a setting and tests again in the same session, and the agent hears of it despite its own knecht.yaml', async () => {
    const s = await inSetup()
    await s.turn(async () => s.write({ 'knecht.yaml': 'bootCommands:\n  - npm ci\n' }))
    expect((await onId(startRoute, s.project.id, { bootCommands: 'composer install', devServer: null, previewPort: null })).status).toBe(200)
    expect((await view(s.project)).sessionId).toBe(s.sessionId)
    await s.turn()
    expect(agent.message).toContain('- composer install')
  })

  it('tests again without losing what the repository sets itself', async () => {
    const s = await inSetup({ ddevEnv: { detected: { source: 'generated', fields: {}, warnings: [], repoConfig: { bootCommands: 'pnpm install' } } } as never })
    await s.turn()
    await onId(startRoute, s.project.id, { devServer: 'npm run dev', previewPort: 3000 })
    await s.turn()
    expect(agent.message).toContain('- pnpm install')
    expect(agent.message).toContain('npm run dev')
  })

  it.each([
    ['starts over with the database of the project', 'dump.sql', true],
    ['keeps the one of the preview when none is saved', null, false],
  ])('tests again and %s', async (_, dbDumpPath, startsOver) => {
    const s = await inSetup({ database: 'mysql:8.0' })
    await s.turn()
    db.update(schema.projects).set({ dbDumpPath }).where(eq(schema.projects.id, s.project.id)).run()
    expect((await onId(startRoute, s.project.id)).status).toBe(200)
    await s.turn()
    expect(database.removed).toEqual(startsOver ? [s.sessionId] : [])
  })

  it('cannot save a database that was only asked for', async () => {
    const s = await inSetup()
    await s.turn(async () => {
      s.write({ 'knecht.yaml': `${CONFIG}stack:\n  database: mysql:8.0\n` })
      expect((await s.bridge({ op: 'ask', kind: 'dump', text: 'The site needs its content' })).status).toBe(200)
    })
    const [request] = (await view(s.project)).requests
    expect((await onId(answerRoute, s.sessionId, { answers: [{ id: request!.id, value: 'save' }] })).status).toBe(400)
    expect((await onId(answerRoute, s.sessionId, { answers: [{ id: request!.id, value: 'create' }] })).status).toBe(200)
  })

  it('skips the setup, which stops the agent and leaves the project usable', async () => {
    const s = await inSetup()
    await callRoute(skipRoute, { method: 'DELETE', route: '/:id', path: `/${s.project.id}` })
    expect(s.queued()).toEqual([])
    expect(requireProject(s.project.id).setup).toBeNull()
    expect(getSessionRow(s.sessionId)).toBeDefined()
    expect((await onId(startRoute, s.project.id)).status).toBe(409)
  })
})
