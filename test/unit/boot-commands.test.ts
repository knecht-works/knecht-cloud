import { describe, expect, it } from 'vitest'
import { detectEnv, parseDdevConfig, repoShipsDdevConfig, type ReadFile } from '#server/utils/env-detect'
import { detectFramework } from '#server/utils/framework'
import { suggestBootCommands, suggestDevServer } from '#server/utils/boot-commands'

type Files = Record<string, string | object>

function reader(files: Files): ReadFile {
  return (path) => {
    const file = files[path]
    return file === undefined ? null : typeof file === 'string' ? file : JSON.stringify(file)
  }
}

function suggest(files: Files): string[] {
  const read = reader(files)
  const detected = detectEnv(read, 'shop')
  const framework = detectFramework(read)?.id ?? null
  const result = suggestBootCommands(read, detected, framework)
  return result ? result.split('\n') : []
}

function devServer(files: Files) {
  const read = reader(files)
  const ddevText = read('.ddev/config.yaml')
  const ddev = repoShipsDdevConfig(ddevText) ? parseDdevConfig(ddevText) : null
  return suggestDevServer(read, detectEnv(read, 'shop'), ddev)
}

describe('suggestBootCommands', () => {
  it('combines composer, package manager build, and stack command for a ddev Craft project', () => {
    expect(suggest({
      '.ddev/config.yaml': 'name: shop\ntype: craftcms\n',
      'composer.json': { require: { 'craftcms/cms': '^5.0' } },
      'package.json': { scripts: { build: 'vite build' } },
      'pnpm-lock.yaml': '',
    })).toEqual([
      'ddev composer install',
      'ddev pnpm install',
      'ddev pnpm run build',
      'if ddev craft install/check; then ddev craft up --noBackup; fi',
    ])
  })

  it.each(['^6.0.0', '^6.0.0-beta.3', '6.x-dev'])('runs Craft %s through artisan, since it is a Laravel app', (version) => {
    const composer = { require: { 'craftcms/cms': version, 'laravel/framework': '^13.17' } }
    expect(suggest({ '.ddev/config.yaml': 'name: shop\ntype: laravel\n', 'composer.json': composer })).toEqual([
      'ddev composer install',
      'if ddev artisan craft:install:check; then ddev artisan craft:up --noBackup; fi',
    ])
    expect(suggest({ 'composer.json': composer })).toContain('if php artisan craft:install:check; then php artisan craft:up --noBackup; fi')
  })

  it('skips watch scripts and picks production/prod build scripts', () => {
    expect(suggest({
      '.ddev/config.yaml': 'name: shop\n',
      'package.json': { scripts: { build: 'vite build --watch', prod: 'mix --production' } },
    })).toEqual([
      'ddev npm install',
      'ddev npm run prod',
    ])
  })

  it('suggests only install for a standalone JS app without ddev or composer', () => {
    expect(suggest({
      'package.json': { dependencies: { next: '^15.0.0' }, scripts: { dev: 'next dev', build: 'next build' } },
      'bun.lock': '',
    })).toEqual(['bun install'])
  })

  it('skips composer install when composer.json only constrains PHP', () => {
    expect(suggest({
      'composer.json': { require: { php: '^8.3' } },
      'package.json': { scripts: { build: 'vite build' } },
    })).toEqual(['npm install'])
  })

  it('runs commands directly without ddev prefix when there is no .ddev/config.yaml', () => {
    expect(suggest({
      'composer.json': { require: { 'laravel/framework': '^12.0' } },
      'package.json': { scripts: { build: 'vite build' } },
    })).toEqual([
      'composer install',
      'npm install',
      'npm run build',
      'php artisan migrate --force',
    ])
  })

  it('returns nothing when knecht.yaml already defines bootCommands', () => {
    expect(suggest({
      'knecht.yaml': 'bootCommands:\n  - make setup\n',
      'composer.json': { require: { 'craftcms/cms': '^5.0' } },
      'package.json': { scripts: { build: 'vite build' } },
    })).toEqual([])
  })
})

describe('suggestDevServer', () => {
  it('picks the Vite port exposed in .ddev/config.yaml (e.g. CraftCMS + Vite on 3000)', () => {
    expect(devServer({
      '.ddev/config.yaml': 'name: craft\ntype: craftcms\nweb_extra_exposed_ports:\n  - name: vite\n    container_port: 3000\n',
      'package.json': { scripts: { dev: 'vite', build: 'vite build' } },
    })).toEqual({ command: 'npm run dev', port: 3000 })
  })

  it('reads the port from the Vite config', () => {
    const files = { '.ddev/config.yaml': 'name: craft\ntype: craftcms\n', 'package.json': { scripts: { dev: 'vite' } } }
    expect(devServer({ ...files, 'vite.config.js': 'export default {\n  // server: { port: 4000 },\n  server: {\n    fs: { strict: false },\n    https: true,\n    port: 3000,\n  },\n}' }))
      .toEqual({ command: 'npm run dev', port: 3000 })
    for (const unclear of ['{ preview: { port: 4000 } }', '{ server: { host: true }, preview: { port: 4000 } }', '{ server: { hmr: { clientPort: 443 }, port: 4000 } }', '{ server: { port } }']) {
      expect(devServer({ ...files, 'vite.config.ts': `export default ${unclear}` }), unclear).toEqual({ command: 'npm run dev', port: 5173 })
    }
  })

  it('uses default port 5173 for Vite / Vite+ and respects the package manager', () => {
    expect(devServer({
      'package.json': { scripts: { dev: 'vp dev' } },
      'pnpm-lock.yaml': '',
    })).toEqual({ command: 'pnpm run dev', port: 5173 })
  })

  it('reads an explicit --port flag for Nuxt/Next', () => {
    expect(devServer({
      'package.json': { scripts: { dev: 'nuxi dev --host 0.0.0.0 --port 4000' } },
      'pnpm-lock.yaml': '',
    })).toEqual({ command: 'pnpm run dev', port: 4000 })
    expect(devServer({
      'package.json': { scripts: { dev: 'next dev' } },
    })).toEqual({ command: 'npm run dev', port: 3000 })
  })

  it('suggests nothing when ddev already runs the dev server', () => {
    expect(devServer({
      '.ddev/config.yaml': 'name: craft\ntype: craftcms\nweb_extra_exposed_ports:\n  - name: vite\n    container_port: 3000\nweb_extra_daemons:\n  - name: vite\n    command: npm run dev\n',
      'package.json': { scripts: { dev: 'vite' } },
    })).toBeNull()
  })

  it('shows the PHP app and not its Vite server when Knecht generates the environment', () => {
    const vite = { scripts: { dev: 'vite', build: 'vite build' } }
    expect(devServer({ 'composer.json': { require: { 'laravel/framework': '^12.0' } }, 'package.json': vite })).toEqual({ command: 'php artisan serve', port: 8000 })
    expect(devServer({ 'composer.json': { require: { 'craftcms/cms': '^5.0' } }, 'package.json': vite })).toBeNull()
  })

  it('ignores unknown scripts like mix and respects knecht.yaml', () => {
    expect(devServer({
      'package.json': { scripts: { dev: 'mix', serve: 'mix watch' } },
    })).toBeNull()
    expect(devServer({
      'knecht.yaml': 'devServer:\n  command: make dev\n  port: 8080\n',
      'package.json': { scripts: { dev: 'vite' } },
    })).toBeNull()
  })
})
