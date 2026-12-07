import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { configureSessionEnv, devDaemonCommand, readDdevConfig } from '#server/daemon/ddev'
import type { SessionEnvProject } from '#server/daemon/ddev'
import { devServerLabel } from '#server/utils/dev-origin'

const project = (overrides: Partial<SessionEnvProject> = {}): SessionEnvProject => ({
  id: 5,
  envVars: [],
  sharedFolders: [],
  phpVersion: null,
  nodeVersion: null,
  packageManager: null,
  database: null,
  devServer: null,
  previewPort: null,
  ...overrides,
})

function repo(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'knecht-gen-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return dir
}

// Host ports are masked: they are probed free before each write, so a real value would flake.
function ddevTree(dir: string): string {
  const root = join(dir, '.ddev')
  const files: string[] = []
  const walk = (rel: string) => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const path = rel ? `${rel}/${name}` : name
      if (statSync(join(root, path)).isDirectory()) walk(path)
      else files.push(path)
    }
  }
  walk('')
  return files
    .map(f => `=== .ddev/${f} ===\n${readFileSync(join(root, f), 'utf8')}`)
    .join('\n')
    .replace(/^(host_(?:db|webserver|https|mailpit)_port: ).*$/gm, '$1"<port>"')
}

describe('configureSessionEnv', () => {
  it('generated-plain: a repo without anything gets a headless php project with defaults', async () => {
    const dir = repo({ 'README.md': '# lib' })
    const { env, warnings, injected } = await configureSessionEnv(dir, project(), 42, 'env')
    expect(env.source).toBe('generated')
    expect(warnings).toEqual([])
    expect(injected).toBe(0)
    expect(existsSync(join(dir, '.ddev', 'mysql'))).toBe(false)
    expect(ddevTree(dir)).toMatchSnapshot()
  })

  it('a generated environment runs the database the project picked', async () => {
    const dir = repo({ 'README.md': '# lib' })
    const { env } = await configureSessionEnv(dir, project({ database: 'mysql:8.0' }), 42, 'env')
    expect(env.hasDb.value).toBe(true)
    expect(readDdevConfig(dir)).toMatchObject({ hasDb: true, dbType: 'mysql', dbVersion: '8.0' })
    expect(existsSync(join(dir, '.ddev', 'mysql'))).toBe(true)
  })

  it('a postgres database gets no mysql tuning', async () => {
    const dir = repo({ 'README.md': '# lib' })
    await configureSessionEnv(dir, project({ database: 'postgres:17' }), 42, 'env')
    expect(readDdevConfig(dir)).toMatchObject({ hasDb: true, dbType: 'postgres', dbVersion: '17' })
    expect(existsSync(join(dir, '.ddev', 'mysql'))).toBe(false)
  })

  it('generated-with-versions: detected versions and an override land in config.yaml', async () => {
    const dir = repo({
      'composer.json': '{ "require": { "php": "^8.1" } }',
      '.nvmrc': '20\n',
    })
    const { env } = await configureSessionEnv(dir, project({ phpVersion: '8.2', envVars: [{ key: 'APP_ENV', value: 'dev' }] }), 42, 'env')
    expect(env.phpVersion).toEqual({ value: '8.2', source: 'setting' })
    expect(env.nodeVersion).toEqual({ value: '20', source: '.nvmrc' })
    expect(ddevTree(dir)).toMatchSnapshot()
  })

  it('ddev-tracked: a repo with its own config gets only the overrides, unchanged', async () => {
    const dir = repo({
      '.ddev/config.yaml': 'name: demo\nadditional_hostnames: [alpha]\n',
    })
    const { env } = await configureSessionEnv(dir, project({
      phpVersion: '8.1',
      envVars: [{ key: 'PRIMARY_SITE_URL', value: 'https://demo.ddev.site' }, { key: 'X', value: '"1"' }],
    }), 7, 'env')
    expect(env.source).toBe('ddev')
    expect(env.phpVersion.source).toBe('default')
    expect(ddevTree(dir)).toMatchSnapshot()
  })

  it('generated-with-devserver: the daemon and the preview env', async () => {
    const dir = repo({ 'mise.toml': '[tools]\nnode = "22"\n' })
    const { env, devServerPort } = await configureSessionEnv(dir, project({ devServer: 'npm run dev', previewPort: 3000 }), 42, 'env')
    expect(env.previewPort).toEqual({ value: 3000, source: 'setting' })
    expect(devServerPort).toBe(3000)
    expect(ddevTree(dir)).toMatchSnapshot()
  })

  it('the agent browser goes into the web image only while the session has a preview', async () => {
    const dir = repo()
    const browser = join(dir, '.ddev', 'web-build', 'Dockerfile.knecht-browser')
    await configureSessionEnv(dir, project({ devServer: 'npm run dev', previewPort: 3000 }), 42, 'env')
    expect(existsSync(browser)).toBe(true)
    const { changed } = await configureSessionEnv(dir, project(), 42, 'env')
    expect(changed).toBe(true)
    expect(existsSync(browser)).toBe(false)
  })

  it('generated-with-bun: the repo\'s bun goes into the web image at the pinned version', async () => {
    const dir = repo({ 'package.json': '{ "packageManager": "bun@1.2.3" }', 'bun.lock': '{}' })
    const { env } = await configureSessionEnv(dir, project(), 42, 'env')
    expect(env.packageManager).toEqual({ value: { name: 'bun', version: '1.2.3' }, source: 'package.json' })
    expect(ddevTree(dir)).toMatchSnapshot()
  })

  it('bun without a pinned version installs latest, and the image file goes away when the repo stops using bun', async () => {
    const dir = repo({ 'bun.lock': '{}' })
    await configureSessionEnv(dir, project(), 42, 'env')
    const dockerfile = join(dir, '.ddev', 'web-build', 'Dockerfile.knecht')
    expect(readFileSync(dockerfile, 'utf8')).toBe('RUN npm install -g bun@latest\n')
    expect((await configureSessionEnv(dir, project(), 42, 'env')).changed).toBe(false)
    rmSync(join(dir, 'bun.lock'))
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '')
    const { env, changed } = await configureSessionEnv(dir, project(), 42, 'env')
    expect(env.packageManager).toEqual({ value: { name: 'pnpm', version: null }, source: 'pnpm-lock.yaml' })
    expect(changed).toBe(true)
    expect(existsSync(dockerfile)).toBe(false)
  })

  it('a repo using pnpm also gets the npm-style store path pnpm 9 and 10 read, other repos do not', async () => {
    const readEnv = (dir: string) => parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')).web_environment as string[]
    const pnpm = repo({ 'pnpm-lock.yaml': '' })
    await configureSessionEnv(pnpm, project(), 42, 'env')
    expect(readEnv(pnpm)).toContain('npm_config_store_dir=/mnt/knecht-package-cache/pnpm-store')
    const npm = repo({ 'package-lock.json': '{}' })
    await configureSessionEnv(npm, project(), 42, 'env')
    expect(readEnv(npm)).not.toContain('npm_config_store_dir=/mnt/knecht-package-cache/pnpm-store')
    expect(readEnv(npm)).toContain('pnpm_config_store_dir=/mnt/knecht-package-cache/pnpm-store')
  })

  it('a dev server without a port, or a port without a command: no daemon, no port', async () => {
    const noPort = repo()
    expect((await configureSessionEnv(noPort, project({ devServer: 'npm run dev' }), 42, 'env')).devServerPort).toBeNull()
    expect(ddevTree(noPort)).not.toContain('web_extra_daemons')
    const noCommand = repo()
    expect((await configureSessionEnv(noCommand, project({ previewPort: 3000 }), 42, 'env')).devServerPort).toBeNull()
    expect(ddevTree(noCommand)).not.toContain('web_extra_daemons')
    expect(existsSync(join(noCommand, '.ddev', 'web-build', 'Dockerfile.knecht'))).toBe(false)
  })

  it('the dev server of a generated environment is the site: KNECHT_DEV_SERVER_URL is the preview URL', async () => {
    const dir = repo()
    await configureSessionEnv(dir, project({ devServer: 'npm run dev', previewPort: 3000 }), 42, 'env')
    const env = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')).web_environment as string[]
    expect(env).toContain('KNECHT_PREVIEW_URL=http://42.preview.knecht.test')
    expect(env).toContain('KNECHT_DEV_SERVER_URL=http://42.preview.knecht.test')
    expect(env).toContain('__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=42.preview.knecht.test')
  })

  it('tracked-with-devserver: a repo with its own ddev config runs the dev server next to its site, on the dev origin', async () => {
    const dir = repo({ '.ddev/config.yaml': 'name: demo\n' })
    const { env, devServerPort } = await configureSessionEnv(dir, project({ devServer: 'npm run dev', previewPort: 5173 }), 7, 'env')
    expect(env.source).toBe('ddev')
    expect(devServerPort).toBe(5173)
    expect(readFileSync(join(dir, '.ddev', 'config.yaml'), 'utf8')).toBe('name: demo\n')
    const knecht = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8'))
    expect(knecht.web_extra_daemons.map((d: { name: string }) => d.name)).toEqual(['knecht-dev', 'knecht-forward'])
    const devHost = `${devServerLabel(7)}--7.preview.knecht.test`
    expect(knecht.web_environment).toContain('KNECHT_PREVIEW_URL=http://7.preview.knecht.test')
    expect(knecht.web_environment).toContain(`KNECHT_DEV_SERVER_URL=http://${devHost}`)
    expect(knecht.web_environment).toContain(`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${devHost}`)
    expect(knecht.web_environment).toContain('DDEV_PRIMARY_URL=http://7.preview.knecht.test')
  })

  it('a repo running Vite behind its own ddev config gets the preview host as an allowed host', async () => {
    const dir = repo({ '.ddev/config.yaml': 'name: demo\n' })
    await configureSessionEnv(dir, project(), 7, 'env')
    const knecht = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8'))
    expect(knecht.web_extra_daemons).toBeUndefined()
    expect(knecht.web_environment).toContain('__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=7.preview.knecht.test')
  })

  it('a config Knecht generated on an earlier boot is rewritten, not treated as the repo\'s', async () => {
    const dir = repo({ 'composer.json': '{ "require": { "php": "8.2.*" } }' })
    await configureSessionEnv(dir, project(), 42, 'env')
    const { env } = await configureSessionEnv(dir, project({ nodeVersion: '18' }), 42, 'env')
    expect(env.source).toBe('generated')
    expect(readDdevConfig(dir)).toMatchObject({ generated: true, hasDb: false, phpVersion: '8.2', nodeVersion: '18', hosts: ['knecht-run-42.ddev.site'] })
  })

  it('reports whether the environment definition changed since the last write', async () => {
    const dir = repo({ 'package.json': '{}' })
    expect((await configureSessionEnv(dir, project(), 42, 'env')).changed).toBe(true)
    expect((await configureSessionEnv(dir, project(), 42, 'env')).changed).toBe(false)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2' }), 42, 'env')).changed).toBe(true)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2', devServer: 'npm run dev', previewPort: 3000 }), 42, 'env')).changed).toBe(true)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2', devServer: 'npm run dev', previewPort: 3000 }), 42, 'env')).changed).toBe(false)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2' }), 42, 'env')).changed).toBe(true)
  })
})

describe('devDaemonCommand', () => {
  it('wraps the command in knecht-run and a login shell and survives both quoting layers', () => {
    expect(devDaemonCommand('npm run dev')).toBe(`exec knecht-run bash -lc 'npm run dev'`)
    // Single quotes close and reopen the inner string; backslash, double quotes and $ are
    // escaped once more for ddev's outer `bash -c "..."`, which unescapes them first.
    expect(devDaemonCommand(`node -e 'console.log("$HOME")'`))
      .toBe(String.raw`exec knecht-run bash -lc 'node -e '\\''console.log(\"\$HOME\")'\\'''`)
    expect(devDaemonCommand('echo `date` \\n')).toBe(String.raw`exec knecht-run bash -lc 'echo \`date\` \\n'`)
  })
})
