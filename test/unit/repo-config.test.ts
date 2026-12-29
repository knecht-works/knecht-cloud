import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { configureSessionEnv, readDdevConfig, type SessionEnvProject } from '#server/daemon/ddev'
import { projectConfigSchema } from '#server/utils/project-config'
import { readRepoConfig, repoConfigText } from '#server/utils/repo-config'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

const SESSION = { id: 42, tier: 'code' as const, urlMode: null }

const settings = (overrides: Partial<SessionEnvProject> = {}): SessionEnvProject => ({
  id: 5,
  name: 'shop',
  envVars: [],
  sharedFolders: [],
  phpVersion: null,
  nodeVersion: null,
  packageManager: null,
  database: null,
  devServer: null,
  previewPort: null,
  bootCommands: '',
  urlMode: 'env',
  ...overrides,
})

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'knecht-yaml-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return dir
}

const FULL = `
stack:
  php: 8.0
  node: 22.10
  packageManager: pnpm
  database: postgres:17
persistentFolders:
  - web/uploads
bootCommands:
  - composer install
  - pnpm install
devServer:
  command: pnpm dev
  port: 5173
baseUrls: database
`

const compose = (dir: string) => readFileSync(join(dir, '.ddev', 'docker-compose.zzz-knecht.yaml'), 'utf8')

describe('knecht.yaml in a checkout', () => {
  it('defines the environment over the project\'s settings', async () => {
    const dir = repo({ 'knecht.yaml': FULL })
    const { env, devServerPort } = await configureSessionEnv(dir, settings({
      phpVersion: '8.4',
      nodeVersion: '20',
      packageManager: 'npm',
      database: 'mysql:8.0',
      sharedFolders: ['storage'],
      bootCommands: 'npm ci',
      devServer: 'npm run dev',
      previewPort: 3000,
    }), SESSION)

    expect(readDdevConfig(dir)).toMatchObject({ phpVersion: '8.0', nodeVersion: '22.10', dbType: 'postgres', dbVersion: '17' })
    expect(env.packageManager.value.name).toBe('pnpm')
    expect(compose(dir)).toContain(':/var/www/html/web/uploads')
    expect(compose(dir)).not.toContain('storage')
    expect(env.bootCommands).toEqual({ value: 'composer install\npnpm install', source: 'knecht.yaml' })
    expect(env.devServer.value).toBe('pnpm dev')
    expect(devServerPort).toBe(5173)
  })

  it('keeps a persistent folder named mid-run out of the commits', async () => {
    const dir = repo({ 'knecht.yaml': 'persistentFolders:\n  - storage\n' })
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
    git('init', '-q')
    await configureSessionEnv(dir, settings(), SESSION)
    writeFileSync(join(dir, 'knecht.yaml'), 'persistentFolders:\n  - web/uploads\n')
    await configureSessionEnv(dir, settings(), SESSION)
    mkdirSync(join(dir, 'web/uploads'), { recursive: true })
    writeFileSync(join(dir, 'web/uploads/photo.jpg'), 'x')

    expect(git('status', '--porcelain', '-uall')).toBe('?? knecht.yaml\n')
  })

  it('leaves what it does not name to the project\'s settings', async () => {
    const dir = repo({ 'knecht.yaml': 'bootCommands:\n  - composer install\n' })
    const { env, urlMode } = await configureSessionEnv(dir, settings({ phpVersion: '8.2', sharedFolders: ['storage'], devServer: 'npm run dev', previewPort: 3000 }), SESSION)

    expect(env.bootCommands.value).toBe('composer install')
    expect(readDdevConfig(dir)?.phpVersion).toBe('8.2')
    expect(compose(dir)).toContain('/storage:/var/www/html/storage')
    expect(env.devServer).toEqual({ value: 'npm run dev', source: 'setting' })
    expect(urlMode).toBe('env')
  })

  it('counts alone in the session that sets up the project', async () => {
    const dir = repo({ '.ddev/config.yaml': 'type: php\n', 'knecht.yaml': 'bootCommands:\n  - composer install\n' })
    const project = settings({ devServer: 'npm run dev', previewPort: 5173 })
    expect((await configureSessionEnv(dir, project, SESSION)).env.devServer.value).toBe('npm run dev')
    expect((await configureSessionEnv(dir, { ...project, setup: { sessionId: SESSION.id } }, SESSION)).env.devServer.value).toBeNull()
    expect((await configureSessionEnv(dir, { ...project, setup: { sessionId: SESSION.id + 1 } }, SESSION)).env.devServer.value).toBe('npm run dev')
  })

  it('can take the boot commands away from a project that has some', async () => {
    const dir = repo({ 'knecht.yaml': 'bootCommands: []\n' })
    const { env } = await configureSessionEnv(dir, settings({ bootCommands: 'npm ci' }), SESSION)
    expect(env.bootCommands).toEqual({ value: '', source: 'knecht.yaml' })
  })

  it('keeps the URL mode a session already runs on', async () => {
    const dir = repo({ 'knecht.yaml': 'baseUrls: database\n' })
    expect((await configureSessionEnv(dir, settings(), { ...SESSION, tier: 'preview', urlMode: 'env' })).urlMode).toBe('env')
  })

  it('leaves the stack to a repo\'s own ddev config and says so, while the rest still applies', async () => {
    const dir = repo({
      '.ddev/config.yaml': 'name: demo\nphp_version: "8.3"\n',
      'knecht.yaml': 'stack:\n  php: 8.1\ndevServer:\n  command: npm run dev\n  port: 5173\n',
    })
    const { env, warnings, devServerPort } = await configureSessionEnv(dir, settings(), SESSION)

    expect(env.phpVersion).toEqual({ value: '8.3', source: '.ddev/config.yaml' })
    expect(warnings).toEqual(['The stack in knecht.yaml is ignored: .ddev/config.yaml defines it'])
    expect(devServerPort).toBe(5173)
  })

  it('rewrites addresses only where a ddev config names one, and says so', async () => {
    const files = { 'knecht.yaml': 'baseUrls: database\n' }
    const own = await configureSessionEnv(repo({ ...files, '.ddev/config.yaml': 'name: demo\n' }), settings(), SESSION)
    expect(own).toMatchObject({ urlMode: 'rewrite', warnings: [] })

    const generated = await configureSessionEnv(repo(files), settings({ urlMode: 'rewrite' }), SESSION)
    expect(generated.urlMode).toBe('env')
    expect(generated.warnings).toEqual([expect.stringContaining('baseUrls in knecht.yaml is ignored')])

    expect(await configureSessionEnv(repo({}), settings({ urlMode: 'rewrite' }), SESSION)).toMatchObject({ urlMode: 'env', warnings: [] })
  })

  it.each([
    ['a misspelled key', 'devserver:\n  command: npm run dev\n  port: 5173\n', 'Unrecognized key: "devserver"'],
    ['a misspelled nested key', 'stack:\n  nodejs: 22\n', 'stack: Unrecognized key: "nodejs"'],
    ['a version ddev does not have', 'stack:\n  php: 9.9\n', 'stack.php: '],
    ['a dev server without its port', 'devServer:\n  command: npm run dev\n', 'devServer.port: '],
    ['a port without its dev server', 'devServer:\n  port: 5173\n', 'devServer.command: '],
    ['the port the preview itself uses', `devServer:\n  command: npm run dev\n  port: ${PREVIEW_FORWARD_PORT}\n`, 'devServer.port: Port '],
    ['a port that is not a number', 'devServer:\n  command: npm run dev\n  port: http\n', 'devServer.port: '],
    ['a value left empty', 'devServer:\n  command: ""\n  port: 5173\n', 'devServer.command: Is empty'],
    ['a group written as a value', 'stack: php\n', 'stack: '],
    ['a folder outside the repository', 'persistentFolders:\n  - ../secrets\n', 'persistentFolders: Invalid folder path'],
    ['two commands in one entry', 'bootCommands:\n  - |\n    composer install\n    npm ci\n', 'bootCommands.0: Each entry is one command on one line'],
    ['broken YAML', 'bootCommands: [composer install\n', 'not valid YAML: '],
  ])('names %s', async (_case, file, error) => {
    const { configError } = await configureSessionEnv(repo({ 'knecht.yaml': file }), settings(), SESSION)
    expect(configError).toContain(error)
  })

  it('is ignored as a whole when one part of it is wrong, with the reason as a warning', async () => {
    const dir = repo({ 'knecht.yaml': 'bootCommands:\n  - composer install\nbaseUrl: database\n' })
    const { env, configError, warnings } = await configureSessionEnv(dir, settings({ bootCommands: 'npm ci' }), SESSION)

    expect(warnings).toEqual([`knecht.yaml is ignored: ${configError}`])
    expect(env.bootCommands).toEqual({ value: 'npm ci', source: 'setting' })
  })

  it('does not read a file outside the checkout through a symlinked knecht.yaml', async () => {
    const outside = join(mkdtempSync(join(tmpdir(), 'knecht-host-')), 'secrets.yaml')
    writeFileSync(outside, 'databasePassword: hunter2\n')
    const dir = repo({ 'config/knecht.yaml': 'bootCommands:\n  - composer install\n' })
    symlinkSync(outside, join(dir, 'knecht.yaml'))
    const leaked = await configureSessionEnv(dir, settings({ bootCommands: 'npm ci' }), SESSION)

    expect(leaked.warnings).toEqual([])
    expect(leaked.env.bootCommands.source).toBe('setting')

    const inside = repo({ 'config/knecht.yaml': 'bootCommands:\n  - composer install\n' })
    symlinkSync('config/knecht.yaml', join(inside, 'knecht.yaml'))
    expect((await configureSessionEnv(inside, settings(), SESSION)).env.bootCommands.value).toBe('composer install')
  })

  it('reads an empty file as one that sets nothing', async () => {
    const dir = repo({ 'knecht.yaml': '# nothing yet\n' })
    const { env, configError } = await configureSessionEnv(dir, settings({ bootCommands: 'npm ci' }), SESSION)
    expect(configError).toBeUndefined()
    expect(env.bootCommands.source).toBe('setting')
  })
})

it('takes the same values in knecht.yaml as the project API saves', () => {
  const file = 'stack:\n  node: 22.10\n  database: mariadb:11.8\npersistentFolders:\n  - ./web/uploads/\ndevServer:\n  command: " npm run dev "\n  port: 5173\n'
  const api = projectConfigSchema.parse({ nodeVersion: '22.10', database: 'mariadb:11.8', sharedFolders: ['./web/uploads/'], devServer: ' npm run dev ', previewPort: 5173 })
  expect(readRepoConfig(() => file).repoConfig).toEqual(api)
})

it('writes a knecht.yaml that reads back as the same settings', () => {
  const config = {
    phpVersion: '8.0',
    nodeVersion: '22',
    packageManager: 'pnpm',
    database: 'mariadb:10.11',
    bootCommands: 'composer install\nnpm run build -- --mode "dev: #1"',
    devServer: 'npm run dev',
    previewPort: 5173,
    sharedFolders: ['web/uploads'],
    urlMode: 'rewrite',
  } as const
  const text = repoConfigText({ ...config, sharedFolders: [...config.sharedFolders] })
  expect(readRepoConfig(() => text)).toEqual({ repoConfig: config })
})
