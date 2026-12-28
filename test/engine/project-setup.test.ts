import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { PageFacts } from '#server/daemon/page-check'
import type { ProjectSetup } from '#shared/utils/setup'
import { credentialsFor, git, remoteWithMain } from '../helpers/git-remote'
import { getSessionRow, makeProject } from '../helpers/db'
import { sandbox } from '../helpers/fakes/sandbox'

// Only docker, the hosting provider and the agent are fakes: the checkout is a real clone and every git command runs on it.
vi.mock('#server/daemon/sandbox', async (importOriginal: () => Promise<typeof import('#server/daemon/sandbox')>) => {
  const { module } = await import('../helpers/fakes/sandbox')
  const { sessionCheckoutDir } = await import('#server/utils/storage')
  const { execa } = await import('execa')
  const fake = await module(importOriginal)
  return {
    ...fake,
    execInContainer: (container: string, command: string[], options?: object, env?: Record<string, string>) => env?.KNECHT_LOOK
      ? Promise.resolve({ stdout: JSON.stringify({ ...FACTS, ...site.facts }) })
      : command[0] === 'git'
        ? execa('git', command.slice(1), { ...options, env, cwd: sessionCheckoutDir(Number(/\d+/.exec(container)![0])) })
        : fake.execInContainer(container, command, options, env),
  }
})
vi.mock('#server/daemon/workspace', importOriginal => import('../helpers/fakes/workspace').then(m => m.module(importOriginal)))
vi.mock('#server/daemon/sandbox-files', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/sandbox-files')>(),
  prepareMountPoints: async (dir: string, folders: string[]) => folders.forEach(folder => mkdirSync(join(dir, folder), { recursive: true })),
}))
vi.mock('#server/utils/github-app', () => import('../helpers/fakes/github').then(m => m.module))
vi.mock('#server/daemon/db-base', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/db-base')>(),
  removeDbVolumes: async () => {},
}))
vi.mock('#server/daemon/web-container', () => ({ webContainerFailure: async () => '' }))
vi.mock('#server/daemon/failure-diagnosis', () => ({ diagnoseRunFailure: async () => {} }))

const site = vi.hoisted(() => ({ port: 0, status: 200, facts: {} as Partial<PageFacts> }))
// What the browser in the container prints. The script itself needs a real one.
const FACTS: PageFacts = { status: 200, url: 'http://1.preview.knecht.test/', title: 'Shop', text: 'Welcome', images: { total: 0, broken: 0 }, assets: [], scriptErrors: [], links: [] }
vi.mock('#server/utils/sandbox-assets', () => ({ readSandboxAsset: async () => Buffer.from('') }))
vi.mock('#server/daemon/ddev', async importOriginal => ({
  ...await importOriginal<typeof import('#server/daemon/ddev')>(),
  previewTargetPort: () => site.port,
}))
vi.mock('#server/daemon/start-page', async (importOriginal) => {
  const { requireStartPage } = await importOriginal<typeof import('#server/daemon/start-page')>()
  return { requireStartPage: (sessionId: number, signal?: AbortSignal) => requireStartPage(sessionId, signal, { startingMs: 0, errorMs: 0 }) }
})

const hosting = vi.hoisted(() => ({ remote: '', pullRequests: [] as { head: string, title: string, body: string }[] }))
vi.mock('#server/git', () => ({
  gitProvider: () => ({
    credentials: async () => credentialsFor(hosting.remote),
    createPullRequest: async (_repo: unknown, params: { head: string, title: string, body: string }) => {
      const existing = hosting.pullRequests.some(pr => pr.head === params.head)
      hosting.pullRequests.push(params)
      return { url: 'https://git.test/pull/7', number: 7, existing, body: params.body }
    },
    projectMeta: async () => ({}),
    repoUrl: () => 'https://git.test',
  }),
}))

type Turn = (sessionId: number) => Promise<string>
const WORKS = { works: true, problem: '' }
const agent = vi.hoisted(() => ({ turns: [] as Turn[], messages: [] as string[], look: async (): Promise<{ works: boolean, problem: string }> => ({ works: true, problem: '' }) }))
vi.mock('#server/workflows/actions/ai', async importOriginal => ({
  ...await importOriginal<typeof import('#server/workflows/actions/ai')>(),
  runFollowupPrompt: async (rt: { sessionId: number, sandbox: { ensureUp: () => Promise<void> } }, message: string, sink: { item: (item: object) => void }) => {
    await rt.sandbox.ensureUp()
    agent.messages.push(message)
    const text = await agent.turns.shift()!(rt.sessionId)
    sink.item({ key: 'answer', type: 'message', text })
    return text
  },
  askFreshAgent: () => agent.look(),
}))

const { db, schema } = await import('#server/db')
const { updateSettings } = await import('#server/utils/settings')
const { sessionCheckoutDir } = await import('#server/utils/storage')
const { requireProject, updateProjectConfig } = await import('#server/stores/projects')
const { openEnvRequests } = await import('#server/stores/env-requests')
const { createFollowup } = await import('#server/stores/followups')
const { archiveEnv, stopEnv } = await import('#server/daemon/envs')
const { dispatchRuns } = await import('#server/daemon/dispatcher')
const { sessionHasActiveWork } = await import('#server/stores/sessions')
const { bridgeToken } = await import('#server/utils/agent-bridge')
const { asMember } = await import('../helpers/login')
const { callRoute } = await import('../helpers/routes')
const bridge = (await import('#server/routes/agent-bridge.post')).default
const testHandler = await asMember('setup-user', (await import('#server/api/projects/[id]/setup/test.post')).default)
const valuesHandler = await asMember('value-user', (await import('#server/api/sessions/[id]/env-values.post')).default)
const viewHandler = (await import('#server/api/projects/[id]/setup/index.get')).default
const patchHandler = (await import('#server/api/projects/[id].patch')).default
const saveHandler = (await import('#server/api/projects/[id]/setup/save.post')).default

const server = createServer((_req, res) => {
  res.statusCode = site.status
  res.end()
})
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  site.port = (server.address() as AddressInfo).port
})
afterAll(() => server.close())

const DDEV_REPO = { '.ddev/config.yaml': 'name: shop\ntype: php\n', '.gitignore': '/vendor/\n', 'index.php': '<?php broken' }

function repoWith(files: Record<string, string>): string {
  const remote = remoteWithMain()
  const work = mkdtempSync(join(tmpdir(), 'knecht-setup-'))
  execFileSync('git', ['clone', '-q', '--branch', 'main', remote, work])
  write(work, files)
  git(work, 'add', '-A')
  git(work, '-c', 'user.name=t', '-c', 'user.email=t@knecht.test', 'commit', '-qm', 'site')
  git(work, 'push', '-q', 'origin', 'main')
  return remote
}

function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

beforeEach(() => {
  site.status = 200
  site.facts = {}
  hosting.remote = repoWith(DDEV_REPO)
  hosting.pullRequests.length = 0
  agent.turns.length = 0
  agent.messages.length = 0
  agent.look = async () => WORKS
  updateSettings({ aiKeyEnc: 'a-key' })
})

const newProject = () => makeProject({ setup: { sessionId: null } })
const onProject = (id: number, path: string) => ({ route: `/projects/:id/setup${path}`, path: `/projects/${id}/setup${path}` })
const test = (id: number, body: object = {}) => callRoute(testHandler, { ...onProject(id, '/test'), body })
const save = (id: number) => callRoute(saveHandler, onProject(id, '/save'))
const view = async (id: number) => (await callRoute(viewHandler, { ...onProject(id, ''), method: 'GET' })).json as ProjectSetup

async function settled(id: number): Promise<ProjectSetup> {
  return vi.waitFor(async () => {
    const setup = await view(id)
    expect(setup.status).not.toBe('working')
    return setup
  })
}

const callBridge = (sessionId: number, body: object) =>
  callRoute(bridge, { headers: { 'x-knecht-run-id': String(sessionId), 'x-knecht-token': bridgeToken(sessionId) }, body })
async function callKnecht(sessionId: number, body: object) {
  const res = await callBridge(sessionId, body)
  expect(res.status, res.text).toBe(200)
}
const bootAgain = (sessionId: number) => callKnecht(sessionId, { op: 'preview', action: 'start' })

function commitFix(sessionId: number, files: Record<string, string>) {
  const dir = sessionCheckoutDir(sessionId)
  git(dir, 'checkout', '-qb', 'fix-boot')
  write(dir, files)
  git(dir, 'add', ...Object.keys(files))
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@knecht.test', 'commit', '-qm', 'fix')
}

const fixSettings: Turn = async (sessionId) => {
  write(sessionCheckoutDir(sessionId), { 'knecht.yaml': 'bootCommands:\n  - npm ci\n', 'vendor/by-hand.php': '' })
  await bootAgain(sessionId)
  return 'The lockfile is from npm, so the boot command is npm ci now.'
}

async function repairedByAgent() {
  const project = newProject()
  sandbox.failing.add('bash -lc pnpm install')
  agent.turns.push(fixSettings)
  expect((await test(project.id, { bootCommands: 'pnpm install' })).status).toBe(200)
  return { project, setup: await settled(project.id) }
}

describe('the setup of a project', () => {
  it('is up after a boot that reaches the start page, without an agent, and is over once it is saved', async () => {
    const project = newProject()
    await test(project.id, { bootCommands: 'composer install' })
    const setup = await settled(project.id)
    expect(setup).toMatchObject({ status: 'up', error: null, changes: [], attempts: [{ status: 'success', boot: { status: 'success' }, message: null }] })
    expect(sandbox.commands(setup.sessionId)).toContain('bash -lc composer install')
    expect(agent.messages).toEqual([])

    expect((await save(project.id)).status).toBe(200)
    expect(requireProject(project.id)).toMatchObject({ setup: null, bootCommands: 'composer install' })
    expect((await test(project.id)).status).toBe(409)
  })

  it('lets the agent change the settings, boots again without what it installed by hand, and saves nothing yet', async () => {
    const { project, setup } = await repairedByAgent()
    expect(agent.messages).toHaveLength(1)
    expect(agent.messages[0]).toContain('\'pnpm install\' exited with code 1')
    expect(setup).toMatchObject({
      status: 'up',
      attempts: [
        { boot: { status: 'failed', error: '\'pnpm install\' exited with code 1' }, message: 'The lockfile is from npm, so the boot command is npm ci now.' },
        { boot: { status: 'success' }, message: null },
      ],
      changes: [{ key: 'bootCommands', from: 'pnpm install', to: 'npm ci' }],
    })
    expect(existsSync(join(sessionCheckoutDir(setup.sessionId), 'vendor'))).toBe(false)
    expect(requireProject(project.id).bootCommands).toBe('pnpm install')
  })

  it('takes nothing a boot wrote over into the next one, nor for a fix in the repo', async () => {
    const project = newProject()
    sandbox.around = async (event, apply) => {
      if ('sessionId' in event && 'command' in event && event.command === 'bash -lc pnpm install') {
        write(sessionCheckoutDir(event.sessionId), { 'pnpm-lock.yaml': 'new', 'index.php': 'rewritten' })
      }
      return apply()
    }
    sandbox.failing.add('bash -lc pnpm install')
    agent.turns.push((sessionId) => {
      expect(readFileSync(join(sessionCheckoutDir(sessionId), 'index.php'), 'utf8')).toBe('rewritten')
      return fixSettings(sessionId)
    })
    await test(project.id, { bootCommands: 'pnpm install' })
    const setup = await settled(project.id)
    expect(setup).toMatchObject({ status: 'up', attempts: [{}, { message: null }] })
    expect(git(sessionCheckoutDir(setup.sessionId), 'status', '--porcelain')).toBe('?? knecht.yaml')
  })

  it('keeps the tested settings in Knecht without touching the repo', async () => {
    const { project, setup } = await repairedByAgent()
    expect((await save(project.id)).status).toBe(200)
    expect(requireProject(project.id)).toMatchObject({ setup: null, bootCommands: 'npm ci' })
    expect(existsSync(join(sessionCheckoutDir(setup.sessionId), 'knecht.yaml'))).toBe(false)
    expect(hosting.pullRequests).toEqual([])
  })

  it.each([['finish', save]])('keeps an edit the user saved after the last boot when they %s the setup', async (_, end) => {
    const project = newProject()
    sandbox.failing.add('bash -lc pnpm install')
    agent.turns.push(async (sessionId) => {
      write(sessionCheckoutDir(sessionId), { 'knecht.yaml': 'bootCommands:\n  - npm ci\npersistentFolders:\n  - web/uploads\n' })
      await bootAgain(sessionId)
      return 'The boot command is npm ci now.'
    })
    await test(project.id, { bootCommands: 'pnpm install' })
    expect((await settled(project.id)).status).toBe('up')

    const edit = await callRoute(patchHandler, { route: '/projects/:id', path: `/projects/${project.id}`, method: 'PATCH', body: { bootCommands: 'npm install' } })
    expect(edit.status, edit.text).toBe(200)
    expect((await view(project.id)).changes).toMatchObject([{ key: 'sharedFolders' }])
    expect((await end(project.id)).status).toBe(200)
    expect(requireProject(project.id)).toMatchObject({ setup: null, bootCommands: 'npm install', sharedFolders: ['web/uploads'] })
  })

  it('keeps what the agent found after its session was archived, and the next test starts over in a new one', async () => {
    const { project, setup } = await repairedByAgent()
    const archived = sessionCheckoutDir(setup.sessionId)
    await stopEnv(setup.sessionId)
    await archiveEnv(setup.sessionId)
    expect(existsSync(archived)).toBe(false)
    expect((await view(project.id)).changes).toMatchObject([{ key: 'bootCommands', to: 'npm ci' }])

    await test(project.id, { sharedFolders: ['web/uploads'] })
    const again = await settled(project.id)
    expect(again).toMatchObject({ status: 'up' })
    expect(again.sessionId).not.toBe(setup.sessionId)
    expect(sandbox.commands(again.sessionId)).toContain('bash -lc npm ci')
    expect(existsSync(archived)).toBe(false)
  })

  it.each([['finish', save]])('saves what the agent found when they %s the setup after its session was archived', async (_, end) => {
    const { project, setup } = await repairedByAgent()
    await stopEnv(setup.sessionId)
    await archiveEnv(setup.sessionId)
    expect((await end(project.id)).status).toBe(200)
    expect(requireProject(project.id)).toMatchObject({ setup: null, bootCommands: 'npm ci' })
    expect(existsSync(sessionCheckoutDir(setup.sessionId))).toBe(false)
  })

  it('stops the work on the old branch when the user tests another one', async () => {
    const project = newProject()
    sandbox.failing.add('bash -lc pnpm install')
    agent.turns.push(async (sessionId) => {
      await callKnecht(sessionId, { op: 'env', key: 'STRIPE_KEY', reason: 'the build reads it' })
      git(hosting.remote.replace('file://', ''), 'branch', 'next', 'main')
      updateProjectConfig(project.id, { defaultBranch: 'next' })
      await test(project.id, { bootCommands: 'npm ci' })
      await bootAgain(sessionId).catch(() => {})
      return 'Too late.'
    })
    const old = (await test(project.id, { bootCommands: 'pnpm install' })).json as ProjectSetup
    await vi.waitFor(async () => {
      const setup = await view(project.id)
      expect(setup).toMatchObject({ status: 'up', attempts: [{ status: 'success' }] })
      expect(setup.sessionId).not.toBe(old.sessionId)
      expect(sessionHasActiveWork(old.sessionId)).toBe(false)
    }, { timeout: 10_000 })
    expect(openEnvRequests(old.sessionId)).toEqual([])
  })

  it('goes on with a task of the user after a boot, and boots only once nothing of it would be lost', async () => {
    const { setup } = await repairedByAgent()
    const { sessionId, runId } = setup
    const dir = sessionCheckoutDir(sessionId)
    const start = { op: 'preview', action: 'start' }
    agent.turns.push(async () => {
      write(dir, { 'index.php': '<?php nicer();' })
      const refused = await callBridge(sessionId, start)
      expect(refused.status).toBe(400)
      expect(refused.text).toContain('index.php')
      commitFix(sessionId, { 'index.php': '<?php nicer();' })
      await callKnecht(sessionId, start)
      return 'Booting it.'
    }, async () => 'The page looks nicer.')
    createFollowup({ sessionId, runId, prompt: 'Make the page nicer', requestedBy: 'setup-user', origin: 'dashboard' })
    dispatchRuns()
    await vi.waitFor(() => expect(agent.messages).toHaveLength(3), { timeout: 10_000 })
    expect(agent.messages[2]).toContain('Make the page nicer')
    expect(agent.messages[2]).toContain('knecht-git open-pr')
    expect(readFileSync(join(dir, 'index.php'), 'utf8')).toBe('<?php nicer();')
  })

  it('counts a start page with a server error as failed, and asks for a pull request once the fix in the repo works', async () => {
    const project = newProject()
    site.status = 500
    agent.turns.push(async (sessionId) => {
      expect(getSessionRow(sessionId)).toMatchObject({ tier: 'preview', envState: 'up' })
      commitFix(sessionId, { 'index.php': '<?php works();' })
      site.status = 200
      await bootAgain(sessionId)
      return 'index.php had a syntax error.'
    }, async (sessionId) => {
      await callKnecht(sessionId, { op: 'open-pr', title: 'Fix index.php' })
      return 'Opened a pull request with the fix.'
    })
    await test(project.id)
    const setup = await settled(project.id)
    expect(setup).toMatchObject({
      status: 'up',
      attempts: [
        { boot: { status: 'failed', error: 'The start page returns HTTP 500.' } },
        { boot: { status: 'success' }, message: 'Opened a pull request with the fix.' },
      ],
      changes: [],
    })
    expect(agent.messages[1]).toContain('knecht-git open-pr')
    expect(hosting.pullRequests).toMatchObject([{ head: 'fix-boot' }])

    await test(project.id)
    expect(await settled(project.id)).toMatchObject({ status: 'up', pullRequest: { url: 'https://git.test/pull/7' } })
    expect(agent.messages).toHaveLength(2)
  })

  it('counts a page that answers without showing the site as failed, and shows it to the user', async () => {
    const project = newProject()
    agent.look = async () => ({ works: false, problem: 'It shows the 403 page of the web server.' })
    agent.turns.push(async (sessionId) => {
      agent.look = async () => WORKS
      return fixSettings(sessionId)
    }, async () => 'The database dump is missing.')
    await test(project.id)
    expect(await settled(project.id)).toMatchObject({
      status: 'up',
      attempts: [{ boot: { status: 'failed', error: expect.stringContaining('the 403 page') } }, { boot: { status: 'success' } }],
    })
    expect(agent.messages[0]).toContain('the 403 page')

    agent.look = async () => ({ works: false, problem: 'It shows an installer.' })
    await test(project.id)
    expect(await settled(project.id)).toMatchObject({ status: 'failed', preview: { online: true } })
    expect((await save(project.id)).status).toBe(409)
  })

  it('counts a page whose own styles do not load as failed, also without an AI key', async () => {
    updateSettings({ aiKeyEnc: null })
    const project = newProject()
    site.facts = { assets: [{ url: 'http://1.preview.knecht.test/build/app.css', reason: 'HTTP 404' }] }
    await test(project.id)
    expect(await settled(project.id)).toMatchObject({ status: 'failed', attempts: [{ boot: { error: expect.stringContaining('/build/app.css (HTTP 404)') } }] })
  }, 15_000)

  it('goes by what the browser measured when no agent can judge the page', async () => {
    const project = newProject()
    agent.look = async () => {
      throw new Error('No credit left')
    }
    await test(project.id)
    expect(await settled(project.id)).toMatchObject({ status: 'up' })
  })

  it('waits for the user when the agent cannot fix it, and boots their edit in the same session', async () => {
    const project = newProject()
    sandbox.failing.add('bash -lc make build')
    agent.turns.push(async () => 'The build needs a file that is not in the repo.')
    await test(project.id, { bootCommands: 'make build' })
    const failed = await settled(project.id)
    expect(failed.status).toBe('failed')
    expect((await save(project.id)).status).toBe(409)

    await test(project.id, { bootCommands: 'make dev' })
    const setup = await settled(project.id)
    expect(setup).toMatchObject({ sessionId: failed.sessionId, status: 'up' })
    expect(setup.attempts).toHaveLength(2)
  })

  it('takes an edit of the user over what the agent had set, and keeps the rest of what it found', async () => {
    const project = newProject()
    sandbox.failing.add('bash -lc pnpm install').add('bash -lc npm ci')
    agent.turns.push(async (sessionId) => {
      write(sessionCheckoutDir(sessionId), { 'knecht.yaml': 'bootCommands:\n  - npm ci\npersistentFolders:\n  - web/uploads\n' })
      return 'npm ci fails as well.'
    })
    await test(project.id, { bootCommands: 'pnpm install' })
    await settled(project.id)
    await test(project.id, { bootCommands: 'npm install' })
    const setup = await settled(project.id)
    expect(setup).toMatchObject({ status: 'up', changes: [] })
    expect(sandbox.commands(setup.sessionId)).toContain('bash -lc npm install')
    expect(requireProject(project.id)).toMatchObject({ bootCommands: 'npm install', sharedFolders: ['web/uploads'] })
  })

  it('boots from scratch with a value the agent asked for, or without it when the user boots again', async () => {
    const project = newProject()
    sandbox.failing.add('bash -lc make build')
    const ask: Turn = async (sessionId) => {
      await callKnecht(sessionId, { op: 'env', key: 'STRIPE_KEY', reason: 'the build reads it' })
      return 'The build needs a Stripe key.'
    }
    agent.turns.push(ask, ask)
    await test(project.id, { bootCommands: 'make build' })
    const asking = await settled(project.id)
    expect(asking).toMatchObject({ status: 'failed', envRequests: [{ key: 'STRIPE_KEY', reason: 'the build reads it' }], preview: { online: false } })

    const answer = { route: '/sessions/:id/env-values', path: `/sessions/${asking.sessionId}/env-values`, body: { values: [{ key: 'STRIPE_KEY', value: 'sk_test' }] } }
    expect((await callRoute(valuesHandler, answer)).status).toBe(200)
    const again = await settled(project.id)
    expect(again.attempts).toHaveLength(2)
    expect(requireProject(project.id).envVars).toEqual([{ key: 'STRIPE_KEY', value: 'sk_test' }])
    expect(sandbox.commands(again.sessionId).filter(c => c === 'bash -lc make build')).toHaveLength(2)

    await test(project.id, { bootCommands: 'make dev' })
    expect(await settled(project.id)).toMatchObject({ status: 'up', envRequests: [], preview: { online: true } })
  })

  it('shows the error and calls no agent without an AI key', async () => {
    updateSettings({ aiKeyEnc: null })
    const project = newProject()
    sandbox.failing.add('bash -lc make build')
    await test(project.id, { bootCommands: 'make build' })
    expect(await settled(project.id)).toMatchObject({ status: 'failed', attempts: [{ boot: { error: '\'make build\' exited with code 1' }, message: null, error: null }] })
    expect(agent.messages).toEqual([])
  })

  it('leaves a knecht.yaml of the repo where it is: a change to it is a fix in the repo', async () => {
    hosting.remote = repoWith({ ...DDEV_REPO, 'knecht.yaml': 'bootCommands:\n  - pnpm install\n' })
    const project = newProject()
    sandbox.failing.add('bash -lc pnpm install')
    agent.turns.push(async (sessionId) => {
      commitFix(sessionId, { 'knecht.yaml': 'bootCommands:\n  - npm ci\n' })
      await bootAgain(sessionId)
      return 'knecht.yaml used the wrong package manager.'
    }, async () => 'Opened a pull request.')
    await test(project.id)
    const setup = await settled(project.id)
    expect(setup).toMatchObject({ status: 'up', changes: [] })
    expect(agent.messages).toHaveLength(2)
    expect((await save(project.id)).status).toBe(200)
    expect(requireProject(project.id)).toMatchObject({ setup: null, bootCommands: '' })
    expect(existsSync(join(sessionCheckoutDir(setup.sessionId), 'knecht.yaml'))).toBe(true)
  })

  it('takes another test while the first one still waits for its checkout', async () => {
    const project = newProject()
    await test(project.id, { bootCommands: 'make build' })
    expect((await test(project.id, { bootCommands: 'make dev' })).status).toBe(200)
    const setup = await settled(project.id)
    expect(setup).toMatchObject({ status: 'up', error: null })
    expect(sandbox.commands(setup.sessionId)).toContain('bash -lc make dev')
  })

  it('says why there is no checkout, and the next test starts over in a new session', async () => {
    const project = newProject()
    const { remote } = hosting
    hosting.remote = 'file:///nowhere.git'
    await test(project.id)
    const failed = await settled(project.id)
    expect(failed).toMatchObject({ status: 'failed', error: expect.stringContaining('nowhere.git') })

    hosting.remote = remote
    await test(project.id)
    const setup = await settled(project.id)
    expect(setup).toMatchObject({ status: 'up', error: null })
    expect(setup.sessionId).not.toBe(failed.sessionId)
  })

  it('starts over when its session was deleted', async () => {
    const project = newProject()
    await test(project.id)
    const { sessionId } = await settled(project.id)
    db.delete(schema.sessions).where(eq(schema.sessions.id, sessionId)).run()
    expect(await view(project.id)).toBeNull()
  })
})
