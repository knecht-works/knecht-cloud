import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { previewLabel } from '#shared/utils/preview-host'
import type { DdevDatabase } from '#shared/utils/env-spec'
import type { UrlMode } from '#server/daemon/ddev'
import type { E2eClient, PreviewResponse } from './client'
import { BASE_URL, connectFixture, expectJson, login, openTerminal, previewFetch, readLog } from './client'

interface BootFixture {
  repo: string
  primaryHost?: string
  extraHosts?: string[]
  envVars?: { key: string, value: string }[]
  bootCommands: string
  devServer?: string
  previewPort?: number
  database?: DdevDatabase
  /** The mode Knecht must pick for the detected framework when it connects the repo; 'env' when unset. */
  urlMode?: UrlMode
  loginPath?: string
  dbProbe?: { path: string, json: Record<string, string>, expect: string[] }
  seedDbPath?: string
  bootDeadlineMs?: number
}

const DEFAULT_BOOT_DEADLINE_MS = 8 * 60_000

const BOOT_WORKFLOW = `
version: 1
name: e2e-boot
description: Boot a fixture through its project boot commands.
steps:
  - ddev-start
`

const JS_BOOT = 'ddev npm install && ddev npm run build'
const PHP_BOOT = `ddev composer install\n${JS_BOOT}`

const FIXTURES: BootFixture[] = [
  {
    repo: 'knecht-works/test-php',
    primaryHost: 'test-php.ddev.site',
    extraHosts: ['alpha.test-php.ddev.site'],
    bootCommands: PHP_BOOT,
  },
  {
    repo: 'knecht-works/test-craftcms',
    primaryHost: 'test-craftcms.ddev.site',
    extraHosts: ['en.craftcms.ddev.site', 'de.craftcms.ddev.site', 'cp.craftcms.ddev.site'],
    seedDbPath: 'seed/db.sql.gz',
    bootCommands: PHP_BOOT,
    bootDeadlineMs: 12 * 60_000,
    // The security key deliberately does NOT match the seed's: that only
    // invalidates sessions, and proves a fresh key is enough to boot a dump.
    envVars: envList({
      CRAFT_ENVIRONMENT: 'dev',
      CRAFT_APP_ID: 'CraftKnechtE2E',
      CRAFT_SECURITY_KEY: 'knecht-e2e-security-key-0123456789',
      CRAFT_DEV_MODE: 'true',
      CRAFT_WEB_ROOT: '/var/www/html/web',
      CRAFT_DB_DRIVER: 'mysql',
      CRAFT_DB_SERVER: 'db',
      CRAFT_DB_PORT: '3306',
      CRAFT_DB_DATABASE: 'db',
      CRAFT_DB_USER: 'db',
      CRAFT_DB_PASSWORD: 'db',
      CRAFT_BASE_CP_URL: 'https://cp.craftcms.ddev.site',
      PRIMARY_SITE_URL: 'https://en.craftcms.ddev.site',
      PRIMARY_SITE_URL_DE: 'https://de.craftcms.ddev.site',
    }),
  },
  {
    repo: 'knecht-works/test-kirby',
    primaryHost: 'test-kirby.ddev.site',
    bootCommands: PHP_BOOT,
    bootDeadlineMs: 12 * 60_000,
  },
  {
    repo: 'knecht-works/test-drupal10',
    primaryHost: 'test-drupal10.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    bootCommands: `ddev composer install && ddev drush cr\n${JS_BOOT}`,
    bootDeadlineMs: 12 * 60_000,
    loginPath: '/user/login',
  },
  {
    repo: 'knecht-works/test-drupal11',
    primaryHost: 'test-drupal11.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    bootCommands: `ddev composer install && ddev drush cr\n${JS_BOOT}`,
    bootDeadlineMs: 12 * 60_000,
    loginPath: '/user/login',
  },
  {
    repo: 'knecht-works/test-laravel',
    primaryHost: 'test-laravel.ddev.site',
    bootCommands: `ddev composer install\nddev artisan migrate --force\n${JS_BOOT}`,
    bootDeadlineMs: 12 * 60_000,
    // APP_KEY must decode to exactly 32 bytes: AES-256-CBC rejects any other length
    // on the first web request, after a clean boot.
    envVars: envList({
      APP_NAME: 'test-laravel',
      APP_ENV: 'local',
      APP_KEY: 'base64:a25lY2h0LWUyZS1sYXJhdmVsLWFwcC1rZXktMDEyMzQ=',
      APP_DEBUG: 'true',
      APP_URL: 'https://test-laravel.ddev.site',
      DB_CONNECTION: 'mysql',
      DB_HOST: 'db',
      DB_PORT: '3306',
      DB_DATABASE: 'db',
      DB_USERNAME: 'db',
      DB_PASSWORD: 'db',
      SESSION_DRIVER: 'database',
      CACHE_STORE: 'database',
      QUEUE_CONNECTION: 'database',
    }),
  },
  {
    repo: 'knecht-works/test-typo3',
    primaryHost: 'test-typo3.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    bootCommands: PHP_BOOT,
    bootDeadlineMs: 12 * 60_000,
  },
  {
    repo: 'knecht-works/test-wordpress',
    primaryHost: 'test-wordpress.ddev.site',
    seedDbPath: 'seed/db.sql.gz',
    bootCommands: PHP_BOOT,
    bootDeadlineMs: 12 * 60_000,
    urlMode: 'rewrite',
    loginPath: '/wp/wp-login.php',
  },
  {
    repo: 'knecht-works/test-no-ddev',
    bootCommands: 'pnpm install',
    devServer: 'pnpm dev',
    previewPort: 3000,
    database: 'mysql:8.4',
    envVars: envList({ DATABASE_URL: 'mysql://db:db@db:3306/db' }),
    dbProbe: { path: '/api/notes', json: { text: 'written by the e2e boot' }, expect: ['"driver":"mysql"', 'written by the e2e boot'] },
  },
]

const only = process.env.KNECHT_E2E_FIXTURE
const selected = only
  ? FIXTURES.filter(f => f.repo === only || f.repo.endsWith(`/${only}`))
  : FIXTURES
if (!selected.length) {
  throw new Error(`KNECHT_E2E_FIXTURE=${only} matches none of: ${FIXTURES.map(f => f.repo).join(', ')}`)
}

function envList(vars: Record<string, string>): { key: string, value: string }[] {
  return Object.entries(vars).map(([key, value]) => ({ key, value }))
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

async function cleanup(client: E2eClient, path: string): Promise<void> {
  const res = await client.fetch(path, { method: 'DELETE' })
  if (!res.ok) console.warn(`Cleanup DELETE ${path} failed: ${res.status} ${await res.text()}`)
}

for (const fixture of selected) {
  const deadlineMs = fixture.bootDeadlineMs ?? DEFAULT_BOOT_DEADLINE_MS

  describe(`boot of ${fixture.repo}`, () => {
    let client: E2eClient
    let projectId: number | undefined
    let ownProject = false
    let workflowId: number | undefined
    let runId: number | undefined
    let sessionId: number | undefined

    beforeAll(async () => {
      client = await login()
    })

    afterAll(async () => {
      if (sessionId) await cleanup(client, `/api/sessions/${sessionId}`)
      if (projectId && ownProject) await cleanup(client, `/api/projects/${projectId}`)
      if (workflowId) await cleanup(client, `/api/workflows/${workflowId}`)
    })

    it('boots the fixture and serves every preview origin', { timeout: deadlineMs + 3 * 60_000 }, async () => {
      const connected = await connectFixture(client, fixture.repo)
      projectId = connected.projectId
      ownProject = connected.own

      if (ownProject) {
        expect(connected.urlMode).toBe(fixture.urlMode ?? 'env')
        const { envVars, bootCommands, devServer, previewPort, database } = fixture
        const patched = await client.fetch(`/api/projects/${projectId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ envVars, bootCommands, devServer, previewPort, database }),
        })
        expect(patched.ok).toBe(true)
      }

      if (ownProject && fixture.seedDbPath) {
        const seed = readFromRepo(fixture.repo, connected.defaultBranch, fixture.seedDbPath)
        const uploaded = await client.fetch(`/api/projects/${projectId}/dump?name=seed.sql.gz`, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: new Uint8Array(seed),
        })
        expect(uploaded.ok).toBe(true)
      }

      const imported = await expectJson<{ id: number }>(await client.fetch('/api/workflows/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: BOOT_WORKFLOW }),
      }))
      workflowId = imported.id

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
      const session = await expectJson<{ envState: string, previewHosts: string[] }>(await client.fetch(`/api/sessions/${sessionId}`))
      expect(session.envState).toBe('up')
      if (fixture.primaryHost) expect(session.previewHosts).toContain(fixture.primaryHost)
      else expect(session.previewHosts).toEqual([])
      for (const host of fixture.extraHosts ?? []) {
        expect(session.previewHosts).toContain(host)
      }

      const primary = await previewFetch(run.sessionId, { cookie: client.cookie })
      expect(primary.status, previewFailure('primary origin', primary)).toBe(200)
      expect(primary.body.length).toBeGreaterThan(0)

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

    it('tears the environment down when the session is deleted', async () => {
      expect(sessionId).toBeDefined()
      await expectJson(await client.fetch(`/api/sessions/${sessionId}`, { method: 'DELETE' }))

      const gone = await client.fetch(`/api/runs/${runId}`)
      expect(gone.status).toBe(404)
      const preview = await previewFetch(sessionId!, { cookie: client.cookie })
      expect(preview.status).toBe(404)
      runId = undefined
    })
  })
}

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
      const patched = await client.fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ envVars: fixture.envVars }),
      })
      expect(patched.ok).toBe(true)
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

    it.each([
      ['a code session', []],
      ['a preview', ['  - ddev-start']],
    ])('starts with the files of the repository in a persistent folder: %s', { timeout: DEFAULT_BOOT_DEADLINE_MS + 3 * 60_000 }, async (_name, boot) => {
      if (!ownProject) return
      const patched = await client.fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sharedFolders: ['public'] }),
      })
      expect(patched.ok).toBe(true)
      const finished = await runWorkflow([
        'version: 1',
        'name: e2e-covered-files',
        'description: Look for files a persistent folder covers.',
        'steps:',
        ...boot,
        '  - bash:',
        // The next session finds an old version in the folder.
        '      command: test -s public/favicon.svg && test -z "$(git status --porcelain public)" && echo old > public/favicon.svg',
      ].join('\n'))
      expect(finished.status, finished.log.slice(-4000)).toBe('success')
    })

    it('boots on the file the run wrote, database and dev server included', { timeout: DEFAULT_BOOT_DEADLINE_MS + 3 * 60_000 }, async () => {
      const finished = await runWorkflow(writesKnechtYaml('e2e-knecht-yaml', [
        'stack:',
        `  database: ${fixture.database}`,
        'bootCommands:',
        `  - ${fixture.bootCommands}`,
        '  - echo booted-from-knecht-yaml',
        'devServer:',
        `  command: ${fixture.devServer}`,
        `  port: ${fixture.previewPort}`,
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
