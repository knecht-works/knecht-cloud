import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DdevDatabase } from '#shared/utils/env-spec'
import { parsePreviewHost, previewHostname, previewLabel } from '#shared/utils/preview-host'
import type { ProjectSetup } from '#shared/utils/setup'
import type { UrlMode } from '#server/daemon/ddev'
import { emptyForm, formSettings, guessedForm, repoSetup, UNREAD_REPO, withDatabase, withPastedEnv, type RepoMeta } from '~/utils/setup-form'
import type { E2eClient, PreviewResponse } from './client'
import { BASE_URL, connectFixture, expectJson, login, openTerminal, previewFetch, readLog } from './client'

// Every fixture boots on what Knecht guesses for its repo. A field here is something only a person can know, or what to expect.
interface BootFixture {
  repo: string
  primaryHost?: string
  extraHosts?: string[]
  /** Secrets an env example leaves empty. */
  secrets?: Record<string, string>
  /** For a repo without ddev that supports several databases and names none. */
  database?: DdevDatabase
  /** For a repo whose dev script Knecht does not know as a server. */
  devServer?: { command: string, port: number }
  /** The mode Knecht must pick for the detected framework when it connects the repo; 'env' when unset. */
  urlMode?: UrlMode
  loginPath?: string
  dbProbe?: { path: string, json: Record<string, string>, expect: string[] }
  seedDbPath?: string
  /** The installer that has to answer on an empty database; without one the boot alone counts. */
  installer?: { path: string, host?: string }
  /** Set where the repo has no page (no dev server) or a page without assets. */
  serves?: 'nothing' | 'plain text'
  bootDeadlineMs?: number
}

const DEFAULT_BOOT_DEADLINE_MS = 12 * 60_000

const BOOT_WORKFLOW = `
version: 1
name: e2e-boot
description: Boot a fixture through its project boot commands.
steps:
  - ddev-start
`

// Must decode to exactly 32 bytes: AES-256-CBC rejects any other length on the first web request, after a clean boot.
const APP_KEY = 'base64:a25lY2h0LWUyZS1sYXJhdmVsLWFwcC1rZXktMDEyMzQ='
// Deliberately NOT the one of the seed: that only invalidates sessions, and proves a fresh key is enough to boot a dump.
const CRAFT_SECRETS = { CRAFT_APP_ID: 'CraftKnechtE2E', CRAFT_SECURITY_KEY: 'knecht-e2e-security-key-0123456789' }

const FIXTURES: BootFixture[] = [
  {
    repo: 'knecht-works/test-php',
    primaryHost: 'test-php.ddev.site',
    extraHosts: ['alpha.test-php.ddev.site'],
  },
  {
    repo: 'knecht-works/test-craftcms',
    primaryHost: 'test-craftcms.ddev.site',
    extraHosts: ['en.craftcms.ddev.site', 'de.craftcms.ddev.site', 'cp.craftcms.ddev.site'],
    seedDbPath: 'seed/db.sql.gz',
    installer: { path: '/admin/install', host: 'cp.craftcms.ddev.site' },
    secrets: CRAFT_SECRETS,
  },
  {
    repo: 'knecht-works/test-craftcms-mix',
    primaryHost: 'test-craftcms-mix.ddev.site',
    extraHosts: ['en.craftcms-mix.ddev.site', 'de.craftcms-mix.ddev.site', 'cp.craftcms-mix.ddev.site'],
    seedDbPath: 'seed/db.sql.gz',
    installer: { path: '/admin/install', host: 'cp.craftcms-mix.ddev.site' },
    secrets: CRAFT_SECRETS,
  },
  {
    repo: 'knecht-works/test-craftcms6',
    primaryHost: 'test-craftcms6.ddev.site',
    extraHosts: ['en.craftcms6.ddev.site', 'de.craftcms6.ddev.site', 'cp.craftcms6.ddev.site'],
    seedDbPath: 'seed/db.sql.gz',
    installer: { path: '/admin/install', host: 'cp.craftcms6.ddev.site' },
    secrets: { APP_KEY },
  },
  {
    repo: 'knecht-works/test-kirby',
    primaryHost: 'test-kirby.ddev.site',
  },
  {
    // Its content folder is git-ignored, so even a complete environment has no page to serve.
    repo: 'knecht-works/test-kirby-mise',
    serves: 'nothing',
  },
  {
    repo: 'knecht-works/test-drupal10',
    primaryHost: 'test-drupal10.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    installer: { path: '/core/install.php' },
    loginPath: '/user/login',
  },
  {
    repo: 'knecht-works/test-drupal11',
    primaryHost: 'test-drupal11.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    installer: { path: '/core/install.php' },
    loginPath: '/user/login',
  },
  {
    repo: 'knecht-works/test-laravel',
    primaryHost: 'test-laravel.ddev.site',
    secrets: { APP_KEY },
  },
  {
    repo: 'knecht-works/test-statamic',
    primaryHost: 'test-statamic.ddev.site',
    secrets: { APP_KEY },
    loginPath: '/cp/auth/login',
  },
  {
    // TYPO3 has no installer page to test: its committed settings make every page fail on an empty database.
    repo: 'knecht-works/test-typo3',
    primaryHost: 'test-typo3.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
  },
  {
    repo: 'knecht-works/test-wordpress',
    primaryHost: 'test-wordpress.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    installer: { path: '/wp/wp-admin/install.php' },
    urlMode: 'rewrite',
    loginPath: '/wp/wp-login.php',
  },
  {
    repo: 'knecht-works/test-shopware',
    primaryHost: 'test-shopware.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    installer: { path: '/installer' },
    secrets: { APP_SECRET: 'knecht-e2e-app-secret-0123456789abcdef' },
    urlMode: 'rewrite',
    loginPath: '/admin',
  },
  {
    repo: 'knecht-works/test-no-ddev',
    database: 'mysql:8.4',
    dbProbe: { path: '/api/notes', json: { text: 'written by the e2e boot' }, expect: ['"driver":"mysql"', 'written by the e2e boot'] },
  },
  {
    repo: 'knecht-works/test-nextjs',
    dbProbe: { path: '/api/notes', json: { text: 'written by the e2e boot' }, expect: ['"driver":"postgres"', 'written by the e2e boot'] },
  },
  {
    repo: 'knecht-works/test-bun',
    devServer: { command: 'bun run dev', port: 3000 },
    serves: 'plain text',
  },
]

const only = process.env.KNECHT_E2E_FIXTURE
const selected = only
  ? FIXTURES.filter(f => f.repo === only || f.repo.endsWith(`/${only}`))
  : FIXTURES
if (!selected.length) {
  throw new Error(`KNECHT_E2E_FIXTURE=${only} matches none of: ${FIXTURES.map(f => f.repo).join(', ')}`)
}

type SetupSettings = ReturnType<typeof formSettings>

// What the setup dialog sends when someone only picks the database and pastes the secrets.
async function guessedSettings(client: E2eClient, fixture: BootFixture, branch: string): Promise<SetupSettings> {
  const repo = repoSetup(await expectJson<RepoMeta>(await client.fetch(`/api/github/repos/${fixture.repo}/meta?branch=${encodeURIComponent(branch)}`)))
  const guessed = guessedForm(emptyForm(), repo, UNREAD_REPO)
  const connected = fixture.database ? withDatabase(guessed, repo, fixture.database) : guessed
  const form = withPastedEnv(connected, repo, Object.entries(fixture.secrets ?? {}).map(([key, value]) => ({ key, value })))
  const server = fixture.devServer
  return formSettings(server ? { ...form, devServer: server.command, previewPort: String(server.port) } : form, () => false)
}

async function patchProject(client: E2eClient, projectId: number, settings: Partial<SetupSettings>): Promise<void> {
  await expectJson(await client.fetch(`/api/projects/${projectId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(settings),
  }))
}

interface RunRow {
  id: number
  sessionId: number
  status: 'queued' | 'running' | 'success' | 'failed' | 'cancelled'
  log: string | null
}

async function pollUntilFinished(client: E2eClient, runId: number, deadlineMs: number): Promise<RunRow> {
  const deadline = Date.now() + deadlineMs
  while (true) {
    const runs = await expectJson<Pick<RunRow, 'id' | 'status'>[]>(await client.fetch('/api/runs'))
    const status = runs.find(r => r.id === runId)?.status
    if (!status) throw new Error(`Run ${runId} disappeared from the run list`)
    if (status !== 'queued' && status !== 'running') {
      return await expectJson<RunRow>(await client.fetch(`/api/runs/${runId}`))
    }
    if (Date.now() > deadline) {
      const run = await expectJson<RunRow>(await client.fetch(`/api/runs/${runId}`))
      throw new Error(`Run ${runId} still ${run.status} after ${deadlineMs / 60_000}min. Log:\n${(run.log ?? '').slice(-4000)}`)
    }
    await new Promise(r => setTimeout(r, 5000))
  }
}

function previewFailure(origin: string, res: PreviewResponse): string {
  return `${origin} answered ${res.status}:\n${res.body.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500)}`
}

// Cloned, because raw.githubusercontent.com often answers CI runners with a 503.
function readFromRepo(repo: string, branch: string, path: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'knecht-e2e-'))
  try {
    execFileSync('git', ['clone', '-q', '--depth', '1', '--branch', branch, `https://github.com/${repo}.git`, dir])
    return readFileSync(join(dir, path))
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

interface Asset {
  url: URL
  stylesheet: boolean
}

function assetsOf(sessionId: number, html: string): Asset[] {
  const page = `http://${previewHostname(sessionId, new URL(BASE_URL).host)}/`
  return [...html.matchAll(/<(link|script)\b[^>]*>/g)].flatMap(([tag, name]) => {
    const stylesheet = name === 'link'
    if (stylesheet && !/\brel=["']?stylesheet/.test(tag)) return []
    const address = /\b(?:href|src)=["']?([^"'\s>]+)/.exec(tag)?.[1]
    if (!address) return []
    const url = new URL(address.replaceAll('&amp;', '&'), page)
    return parsePreviewHost(url.host)?.sessionId === sessionId ? [{ url, stylesheet }] : []
  })
}

// Leaves out what a page loads from other sites: only its own files say whether the build or the dev server works.
async function expectAssets(client: E2eClient, sessionId: number, page: PreviewResponse): Promise<Asset[]> {
  const assets = assetsOf(sessionId, page.body)
  expect(assets, 'the page loads no stylesheet or script of its own').not.toEqual([])
  for (const { url, stylesheet } of assets) {
    // Vite sends a stylesheet as JavaScript to anyone who does not ask for it like a browser's <link>.
    const accept = stylesheet ? 'text/css,*/*;q=0.1' : '*/*'
    const res = await previewFetch(sessionId, { host: url.host, path: url.pathname + url.search, cookie: client.cookie, accept })
    expect(res.status, previewFailure(url.href, res)).toBe(200)
    if (stylesheet) expect(res.contentType, url.href).toContain('text/css')
  }
  return assets
}

async function readEnv(client: E2eClient, sessionId: number, name: string): Promise<string> {
  const terminal = await openTerminal(client, sessionId, 'web')
  try {
    terminal.type(`echo "value=[$${name}]"`)
    return await vi.waitFor(() => {
      const value = /^value=\[(.*)\]/m.exec(terminal.output())?.[1]
      expect(value).toBeDefined()
      return value!
    }, { timeout: 10_000, interval: 200 })
  }
  finally {
    await terminal.close()
  }
}

async function cleanup(client: E2eClient, path: string): Promise<void> {
  const res = await client.fetch(path, { method: 'DELETE' })
  if (!res.ok) console.warn(`Cleanup DELETE ${path} failed: ${res.status} ${await res.text()}`)
}

for (const fixture of selected) {
  const deadlineMs = fixture.bootDeadlineMs ?? DEFAULT_BOOT_DEADLINE_MS
  const timeout = deadlineMs + 3 * 60_000

  describe(`boot of ${fixture.repo}`, () => {
    let client: E2eClient
    let projectId: number
    let ownProject = false
    let defaultBranch: string
    let settings: SetupSettings
    let workflowId: number | undefined
    let runId: number | undefined
    let sessionId: number | undefined

    async function boot(): Promise<RunRow> {
      const run = await expectJson<RunRow>(await client.fetch('/api/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, workflowId }),
      }))
      runId = run.id
      sessionId = run.sessionId
      const finished = await pollUntilFinished(client, run.id, deadlineMs)
      if (finished.status !== 'success') {
        throw new Error(`Run ${run.id} finished '${finished.status}'. Log:\n${(finished.log ?? '').slice(-4000)}`)
      }
      const session = await expectJson<{ envState: string }>(await client.fetch(`/api/sessions/${sessionId}`))
      expect(session.envState).toBe('up')
      return finished
    }

    // The way of the setup dialog: its boot counts as up only once the start page answers.
    async function setUp(): Promise<RunRow> {
      const started = await client.fetch(`/api/projects/${projectId}/setup/test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(settings),
      })
      let setup = await expectJson<ProjectSetup>(started)
      runId = setup.runId
      sessionId = setup.sessionId
      const deadline = Date.now() + deadlineMs
      // The first boot decides: with an AI key the agent would go on with a failed one.
      while (setup.status === 'working' && setup.attempts[0]?.boot?.status !== 'failed' && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 5000))
        setup = await expectJson<ProjectSetup>(await client.fetch(`/api/projects/${projectId}/setup`))
      }
      if (fixture.serves === 'nothing') {
        expect(setup.attempts[0]?.boot).toMatchObject({ status: 'failed', error: expect.stringContaining('no page to show') })
        return await expectJson<RunRow>(await client.fetch(`/api/runs/${setup.runId}`))
      }
      if (setup.status !== 'up') {
        throw new Error(`The setup is '${setup.status}': ${JSON.stringify(setup.attempts)}. Log:\n${(await readLog(client, setup.runId)).slice(-4000)}`)
      }
      expect(setup.attempts).toHaveLength(1)
      expect(setup.changes).toEqual([])
      return await expectJson<RunRow>(await client.fetch(`/api/runs/${setup.runId}`))
    }

    async function deleteSession(): Promise<void> {
      if (sessionId) await cleanup(client, `/api/sessions/${sessionId}`)
      sessionId = undefined
    }

    beforeAll(async () => {
      client = await login()
      const connected = await connectFixture(client, fixture.repo)
      projectId = connected.projectId
      ownProject = connected.own
      defaultBranch = connected.defaultBranch
      settings = await guessedSettings(client, fixture, defaultBranch)
      if (ownProject) {
        expect(connected.urlMode).toBe(fixture.urlMode ?? 'env')
        await patchProject(client, projectId, settings)
      }
      const imported = await expectJson<{ id: number }>(await client.fetch('/api/workflows/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: BOOT_WORKFLOW }),
      }))
      workflowId = imported.id
    })

    afterAll(async () => {
      await deleteSession()
      if (ownProject) await cleanup(client, `/api/projects/${projectId}`)
      if (workflowId) await cleanup(client, `/api/workflows/${workflowId}`)
    })

    it.runIf(fixture.seedDbPath)('boots without a dump, up to the installer', { timeout }, async (context) => {
      if (!ownProject) return context.skip('the existing project may have a dump')
      const { sessionId: id } = await boot()
      if (fixture.installer) {
        const { path, host } = fixture.installer
        const page = await previewFetch(id, { path, label: host && previewLabel(host), cookie: client.cookie })
        expect(page.status, previewFailure(path, page)).toBeLessThan(400)
      }
      await deleteSession()
    })

    it('boots the guessed setup and serves every preview origin', { timeout }, async () => {
      if (ownProject && fixture.seedDbPath) {
        const seed = readFromRepo(fixture.repo, defaultBranch, fixture.seedDbPath)
        const uploaded = await client.fetch(`/api/projects/${projectId}/dump?name=seed.sql.gz`, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: new Uint8Array(seed),
        })
        expect(uploaded.ok).toBe(true)
      }

      const run = ownProject ? await setUp() : await boot()
      const session = await expectJson<{ previewHosts: string[] }>(await client.fetch(`/api/sessions/${run.sessionId}`))
      if (fixture.primaryHost) expect(session.previewHosts).toContain(fixture.primaryHost)
      else expect(session.previewHosts).toEqual([])
      for (const host of fixture.extraHosts ?? []) {
        expect(session.previewHosts).toContain(host)
      }
      if (fixture.serves === 'nothing') return

      const primary = await previewFetch(run.sessionId, { cookie: client.cookie })
      expect(primary.status, previewFailure('primary origin', primary)).toBe(200)
      expect(primary.body.length).toBeGreaterThan(0)
      if (!fixture.serves) await expectAssets(client, run.sessionId, primary)

      if (fixture.primaryHost && settings.devServer) {
        const devServer = new URL(await readEnv(client, run.sessionId, 'KNECHT_DEV_SERVER_URL'))
        const viteClient = await previewFetch(run.sessionId, { host: devServer.host, path: '/@vite/client', cookie: client.cookie, accept: '*/*' })
        expect(viteClient.status, previewFailure('dev server', viteClient)).toBe(200)
        expect(viteClient.contentType).toContain('javascript')
      }

      if (fixture.loginPath) {
        const loginPage = await previewFetch(run.sessionId, { path: fixture.loginPath, cookie: client.cookie })
        expect(loginPage.status, `${fixture.loginPath} answered ${loginPage.status}, location: ${loginPage.location}`).toBe(200)
        // A browser drops Secure cookies on an http dashboard, and with them the CMS login.
        if (BASE_URL.startsWith('http:')) {
          expect(loginPage.setCookie.filter(c => /;\s*secure/i.test(c))).toEqual([])
        }
      }

      if (fixture.dbProbe) {
        const { path, json, expect: expected } = fixture.dbProbe
        const written = await previewFetch(run.sessionId, { path, json, cookie: client.cookie, accept: 'application/json' })
        expect(written.status, previewFailure(`write to ${path}`, written)).toBeLessThan(300)
        const read = await previewFetch(run.sessionId, { path, cookie: client.cookie, accept: 'application/json' })
        expect(read.status, previewFailure(`read of ${path}`, read)).toBe(200)
        // Nitro pretty-prints JSON in dev and not in production.
        const compact = (text: string) => text.replace(/\s+/g, '')
        for (const text of expected) expect(compact(read.body)).toContain(compact(text))
      }

      // Not pinned to 200: a CMS may answer a host with a redirect (CP host to login).
      for (const host of fixture.extraHosts ?? []) {
        const labelled = await previewFetch(run.sessionId, { label: previewLabel(host), cookie: client.cookie })
        expect(labelled.status, previewFailure(`preview origin for ${host}`, labelled)).toBeLessThan(400)
      }

      const anonNav = await previewFetch(run.sessionId)
      expect(anonNav.status).toBe(302)
      expect(anonNav.location).toContain('/login')
      const anonSub = await previewFetch(run.sessionId, { accept: '*/*' })
      expect(anonSub.status).toBe(401)
    })

    it('ends what a closed terminal left running, except what was detached', async () => {
      const { services } = await expectJson<{ services: string[] }>(await client.fetch(`/api/sessions/${sessionId}/ssh`))
      for (const service of services.filter(s => s === 'web' || s === 'db')) {
        const watcher = await openTerminal(client, sessionId!, service)
        const left = await openTerminal(client, sessionId!, service)
        left.type('nohup sleep 4001 & sleep 4002 & sleep 4003')
        const running = async () => {
          const seen = watcher.output().length
          watcher.type('for p in /proc/[0-9]*/cmdline; do tr "\\0" " " < $p | command grep "^sleep 400"; done; echo listed-$((1+1))')
          await vi.waitFor(() => expect(watcher.output().slice(seen)).toContain('listed-2'), 5_000)
          return [...watcher.output().slice(seen).matchAll(/^sleep (400\d)/gm)].map(m => m[1]).sort()
        }
        await vi.waitFor(async () => expect(await running(), service).toEqual(['4001', '4002', '4003']), { timeout: 20_000, interval: 500 })

        await left.close()

        await vi.waitFor(async () => expect(await running(), service).toEqual(['4001']), { timeout: 20_000, interval: 500 })
        await watcher.close()
      }
    })

    it('keeps the tested setup in the project', async (context) => {
      if (!ownProject) return context.skip('the existing project is set up already')
      const save = await client.fetch(`/api/projects/${projectId}/setup/save`, { method: 'POST' })
      if (fixture.serves === 'nothing') {
        expect(save.status, await save.text()).toBe(409)
        return
      }
      expect(save.ok, await save.text()).toBe(true)
      const project = await expectJson<Record<string, unknown>>(await client.fetch(`/api/projects/${projectId}`))
      expect(project).toMatchObject({ ...settings, setup: null })
    })

    it('tears the environment down when the session is deleted', async () => {
      expect(sessionId).toBeDefined()
      await expectJson(await client.fetch(`/api/sessions/${sessionId}`, { method: 'DELETE' }))

      const gone = await client.fetch(`/api/runs/${runId}`)
      expect(gone.status).toBe(404)
      const preview = await previewFetch(sessionId!, { cookie: client.cookie })
      expect(preview.status).toBe(404)
      sessionId = undefined
    })

    // While the dev server runs, a page takes its assets from there and would hide a broken build.
    it.runIf(fixture.primaryHost)('shows its styles from the build when no dev server runs', { timeout }, async (context) => {
      if (!ownProject || !settings.devServer) return context.skip('the boot above already ran without one')
      await patchProject(client, projectId, { devServer: null, previewPort: null })
      const { sessionId: id } = await boot()
      const page = await previewFetch(id, { cookie: client.cookie })
      expect(page.status, previewFailure('primary origin', page)).toBe(200)
      const assets = await expectAssets(client, id, page)
      expect(assets.some(asset => asset.stylesheet), 'the page loads no stylesheet of its own').toBe(true)
    })
  })
}

// Hand-written, because it tests that a knecht.yaml sets up a project without any guess or setting.
const REPO_CONFIG_FIXTURE = selected.find(f => f.repo === 'knecht-works/test-no-ddev')

function writesKnechtYaml(name: string, lines: string[]): string {
  const command = `printf '%s\\n' ${lines.map(line => `'${line}'`).join(' ')} > knecht.yaml`
  return `
version: 1
name: ${name}
description: Boot on a knecht.yaml the run writes into its checkout.
steps:
  - bash:
      command: ${JSON.stringify(command)}
  - ddev-start
`
}

if (REPO_CONFIG_FIXTURE) {
  const fixture = REPO_CONFIG_FIXTURE

  describe(`boot of ${fixture.repo} on a knecht.yaml`, () => {
    let client: E2eClient
    let projectId: number
    let ownProject = false
    const workflowIds: number[] = []
    const sessionIds: number[] = []

    async function runWorkflow(source: string): Promise<RunRow & { log: string }> {
      const imported = await expectJson<{ id: number }>(await client.fetch('/api/workflows/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source }),
      }))
      workflowIds.push(imported.id)
      const run = await expectJson<RunRow>(await client.fetch('/api/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, workflowId: imported.id }),
      }))
      sessionIds.push(run.sessionId)
      const finished = await pollUntilFinished(client, run.id, DEFAULT_BOOT_DEADLINE_MS)
      return { ...finished, log: await readLog(client, run.id) }
    }

    // A project the suite creates gets no boot commands, dev server or database: the file has to bring them.
    beforeAll(async () => {
      client = await login()
      const connected = await connectFixture(client, fixture.repo)
      projectId = connected.projectId
      ownProject = connected.own
      if (!ownProject) return
      await patchProject(client, projectId, { envVars: [{ key: 'DATABASE_URL', value: 'mysql://db:db@db:3306/db' }] })
    })

    afterAll(async () => {
      for (const id of sessionIds) await cleanup(client, `/api/sessions/${id}`)
      if (ownProject) await cleanup(client, `/api/projects/${projectId}`)
      for (const id of workflowIds) await cleanup(client, `/api/workflows/${id}`)
    })

    it('refuses to boot on a file with an unknown key and names it', async () => {
      const finished = await runWorkflow(writesKnechtYaml('e2e-knecht-yaml-broken', ['bootcommands:', '  - pnpm install']))
      expect(finished.status).toBe('failed')
      expect(finished.log).toContain('knecht.yaml: Unrecognized key: "bootcommands"')
    })

    it.each([
      ['a code session', []],
      ['a preview', ['  - ddev-start']],
    ])('can write next to a persistent folder whose parents are not in the repo: %s', { timeout: DEFAULT_BOOT_DEADLINE_MS + 3 * 60_000 }, async (_name, boot) => {
      if (!ownProject) return
      const patched = await client.fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sharedFolders: ['storage/deep/uploads'] }),
      })
      expect(patched.ok).toBe(true)
      const finished = await runWorkflow([
        'version: 1',
        'name: e2e-persistent-folder',
        'description: Write next to a persistent folder.',
        'steps:',
        ...boot,
        '  - bash:',
        '      command: mkdir storage/runtime storage/deep/other && touch storage/deep/uploads/file',
      ].join('\n'))
      expect(finished.status, finished.log.slice(-4000)).toBe('success')
    })

    it('boots on the file the run wrote, database and dev server included', { timeout: DEFAULT_BOOT_DEADLINE_MS + 3 * 60_000 }, async () => {
      const finished = await runWorkflow(writesKnechtYaml('e2e-knecht-yaml', [
        'stack:',
        '  database: mysql:8.4',
        'bootCommands:',
        '  - pnpm install',
        '  - echo booted-from-knecht-yaml',
        'devServer:',
        '  command: pnpm dev',
        '  port: 3000',
      ]))
      if (finished.status !== 'success') {
        throw new Error(`Run ${finished.id} finished '${finished.status}'. Log:\n${finished.log.slice(-4000)}`)
      }
      expect(finished.log).toContain('Boot commands (knecht.yaml):')
      expect(finished.log).toContain('booted-from-knecht-yaml')

      const primary = await previewFetch(finished.sessionId, { cookie: client.cookie })
      expect(primary.status, previewFailure('primary origin', primary)).toBe(200)
      const { path, json, expect: expected } = fixture.dbProbe!
      const written = await previewFetch(finished.sessionId, { path, json, cookie: client.cookie, accept: 'application/json' })
      expect(written.status, previewFailure(`write to ${path}`, written)).toBeLessThan(300)
      const read = await previewFetch(finished.sessionId, { path, cookie: client.cookie, accept: 'application/json' })
      for (const text of expected) expect(read.body.replace(/\s+/g, '')).toContain(text.replace(/\s+/g, ''))
    })
  })
}
