import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { configureSessionEnv, readDdevConfig, unescapeDdevCompose } from '#server/daemon/ddev'
import type { SessionEnvProject } from '#server/daemon/ddev'

vi.mock('#server/daemon/sandbox', importOriginal => import('../helpers/fakes/sandbox').then(m => m.module(importOriginal)))

const SESSION = { id: 42, tier: 'code' as const, urlMode: null }

const project = (overrides: Partial<SessionEnvProject> = {}): SessionEnvProject => ({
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

  it('brings the package manager of a repo whose own ddev config does not, and leaves npm and yarn 1 to ddev', async () => {
    const ddev = { '.ddev/config.yaml': 'name: demo\ncorepack_enable: false\n' }
    const built = async (files: Record<string, string>) => {
      const dir = repo({ ...ddev, ...files })
      await configureSessionEnv(dir, project(), SESSION)
      const bun = join(dir, '.ddev', 'web-build', 'Dockerfile.knecht')
      return {
        corepack: !!parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')).corepack_enable,
        bun: existsSync(bun) && readFileSync(bun, 'utf8'),
      }
    }
    expect(await built({ 'pnpm-lock.yaml': '' })).toEqual({ corepack: true, bun: false })
    expect(await built({ 'package.json': '{ "packageManager": "yarn@4.9.1" }' })).toEqual({ corepack: true, bun: false })
    expect(await built({ 'package.json': '{ "packageManager": "yarn@1.22.22" }' })).toEqual({ corepack: false, bun: false })
    expect(await built({ 'package-lock.json': '' })).toEqual({ corepack: false, bun: false })
    expect(await built({ 'package.json': '{ "packageManager": "bun@1.4.5" }' })).toEqual({ corepack: false, bun: 'RUN npm install -g bun@1.4.5\n' })
  })

  it('keeps every file it adds to a repo\'s own .ddev out of the agent\'s commits', async () => {
    const dir = repo({ '.ddev/config.yaml': 'name: demo\n', 'bun.lock': '' })
    execFileSync('git', ['init', '-q', dir])
    execFileSync('git', ['-C', dir, 'add', '-A'])
    await configureSessionEnv(dir, project({ devServer: 'bun run dev', previewPort: 5173 }), SESSION)
    expect(execFileSync('git', ['-C', dir, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' })).toBe('')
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

describe('the dev server command', () => {
  // Undoes what compose does to the environment and supervisord to the double-quoted command line.
  function startLikeDdev(dir: string): string {
    const doc = parse(readFileSync(join(dir, '.ddev', 'config.zzz-knecht.yaml'), 'utf8')) as { web_environment: string[], web_extra_daemons: { name: string, command: string }[] }
    const env = Object.fromEntries(doc.web_environment.map((entry) => {
      const text = unescapeDdevCompose(entry).replaceAll('$$', '$')
      return [text.slice(0, text.indexOf('=')), text.slice(text.indexOf('=') + 1)]
    }))
    const line = doc.web_extra_daemons.find(d => d.name === 'knecht-dev')!.command.replace(/\\(["\\])/g, '$1')
    const bin = repo({ 'knecht-run': '#!/bin/sh\nexec "$@"\n' })
    chmodSync(join(bin, 'knecht-run'), 0o755)
    return execFileSync('bash', ['-c', line], { encoding: 'utf8', env: { ...env, PATH: `${bin}:/usr/bin:/bin` } })
  }

  it('means the same as in a terminal, with the variables of the project', async () => {
    const dir = repo({ 'package.json': '{}' })
    const devServer = String.raw`printf '%s|' "$PORT_A" '$PORT_A' $(echo sub) "a\"b" 'c;d' ; echo end`
    await configureSessionEnv(dir, project({ devServer, previewPort: 3000, envVars: [{ key: 'PORT_A', value: '30 01' }] }), SESSION)
    expect(startLikeDdev(dir)).toBe('30 01|$PORT_A|sub|a"b|c;d|end\n')
  })
})
