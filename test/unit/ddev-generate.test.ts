import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { configureSessionEnv, devDaemonCommand, readDdevConfig } from '#server/daemon/ddev'
import type { SessionEnvProject } from '#server/daemon/ddev'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

const SESSION = { id: 42, tier: 'code' as const, urlMode: null }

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
  bootCommands: '',
  urlMode: 'env',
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

describe('configureSessionEnv', () => {
  it('a generated environment runs the database the project picked', async () => {
    const dir = repo({ 'README.md': '# lib' })
    const { env } = await configureSessionEnv(dir, project({ database: 'mysql:8.0' }), SESSION)
    expect(env.hasDb.value).toBe(true)
    expect(readDdevConfig(dir)).toMatchObject({ hasDb: true, dbType: 'mysql', dbVersion: '8.0' })
    expect(existsSync(join(dir, '.ddev', 'mysql'))).toBe(true)
  })
  it('ddev-tracked: a repo with its own config gets only the overrides, unchanged', async () => {
    const dir = repo({
      '.ddev/config.yaml': 'name: demo\nadditional_hostnames: [alpha]\n',
    })
    const { env } = await configureSessionEnv(dir, project({
      phpVersion: '8.1',
      envVars: [{ key: 'PRIMARY_SITE_URL', value: 'https://demo.ddev.site' }, { key: 'X', value: '"1"' }],
    }), { ...SESSION, id: 7 })
    expect(env.source).toBe('ddev')
    expect(env.phpVersion.source).toBe('default')
    expect(readFileSync(join(dir, '.ddev', 'config.yaml'), 'utf8')).toBe('name: demo\nadditional_hostnames: [alpha]\n')
    const knecht = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8'))
    expect(knecht.name).toBe('knecht-run-7')
    expect(knecht.web_environment).toContain('PRIMARY_SITE_URL=http://7.preview.knecht.test')
  })

  it('bun without a pinned version installs latest, and the image file goes away when the repo stops using bun', async () => {
    const dir = repo({ 'bun.lock': '{}' })
    await configureSessionEnv(dir, project(), SESSION)
    const dockerfile = join(dir, '.ddev', 'web-build', 'Dockerfile.knecht')
    expect(readFileSync(dockerfile, 'utf8')).toBe('RUN npm install -g bun@latest\n')
    expect((await configureSessionEnv(dir, project(), SESSION)).changed).toBe(false)
    rmSync(join(dir, 'bun.lock'))
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '')
    const { env, changed } = await configureSessionEnv(dir, project(), SESSION)
    expect(env.packageManager).toEqual({ value: { name: 'pnpm', version: null }, source: 'pnpm-lock.yaml' })
    expect(changed).toBe(true)
    expect(existsSync(dockerfile)).toBe(false)
  })

  it('reports whether the environment definition changed since the last write', async () => {
    const dir = repo({ 'package.json': '{}' })
    expect((await configureSessionEnv(dir, project(), SESSION)).changed).toBe(true)
    expect((await configureSessionEnv(dir, project(), SESSION)).changed).toBe(false)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2' }), SESSION)).changed).toBe(true)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2', devServer: 'npm run dev', previewPort: 3000 }), SESSION)).changed).toBe(true)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2', devServer: 'npm run dev', previewPort: 3000 }), SESSION)).changed).toBe(false)
    expect((await configureSessionEnv(dir, project({ phpVersion: '8.2' }), SESSION)).changed).toBe(true)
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
