import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkoutReader, type ReadFile } from '#server/utils/env-detect'
import { guessSetup } from '#server/utils/setup-guess'

const fixture = (name: string) => guessSetup(checkoutReader(join(__dirname, '..', 'fixtures', 'setup', name)))

type Files = Record<string, string | object>
const reader = (files: Files): ReadFile => (path) => {
  const file = files[path]
  return file === undefined ? null : typeof file === 'string' ? file : JSON.stringify(file)
}
const guess = (files: Files) => guessSetup(reader(files))
const port = (files: Files) => guess(files).devServer?.port ?? null
const withVite = (config: string, extra: Files = {}) => ({ 'package.json': { scripts: { dev: 'vite' } }, 'vite.config.ts': config, ...extra })

const CRAFT = 'if ddev craft install/check; then ddev craft up --noBackup; fi'
const DRUPAL = 'if ddev drush status --field=bootstrap | grep -q Successful; then ddev drush updatedb -y && ddev drush cr; fi'
const TYPO3 = 'if ddev mysql -e \'SELECT 1 FROM be_users LIMIT 1\'; then ddev typo3 extension:setup && ddev typo3 cache:flush; fi'
const SHOPWARE = 'if ddev console system:is-installed; then touch install.lock && ddev console system:update:finish; fi'
const NPM = ['ddev npm install', 'ddev npm run build']
const NPM_VITE = { command: 'npm run dev', port: 5173, commandSource: 'package.json', portSource: 'vite.config.js' }

describe('the setup guessed for the test repos', () => {
  it.each([
    ['test-php', NPM, NPM_VITE],
    ['test-craftcms', ['ddev composer install', ...NPM, CRAFT], { ...NPM_VITE, port: 3000 }],
    ['test-craftcms-mix', ['ddev composer install', 'ddev npm install', 'ddev npm run prod', CRAFT], null],
    ['test-craftcms6', ['ddev composer install', ...NPM, CRAFT], NPM_VITE],
    ['test-kirby', ['ddev composer install', ...NPM], NPM_VITE],
    ['test-kirby-mise', ['composer install', 'pnpm install', 'pnpm run build'], null],
    ['test-drupal10', ['ddev composer install', ...NPM, DRUPAL], NPM_VITE],
    ['test-drupal11', ['ddev composer install', ...NPM, DRUPAL], NPM_VITE],
    ['test-laravel', ['ddev composer install', ...NPM, 'ddev artisan migrate --force'], NPM_VITE],
    ['test-statamic', ['ddev composer install', 'ddev pnpm install', 'ddev pnpm run build', 'ddev artisan migrate --force'], { ...NPM_VITE, command: 'pnpm run dev', portSource: 'vite.config.ts' }],
    ['test-typo3', ['ddev composer install', ...NPM, TYPO3], NPM_VITE],
    ['test-wordpress', ['ddev composer install', ...NPM], NPM_VITE],
    ['test-shopware', ['ddev composer install', SHOPWARE], null],
    ['test-no-ddev', ['pnpm install'], { command: 'pnpm run dev', port: 3000, commandSource: 'package.json', portSource: 'package.json' }],
    ['test-nextjs', ['npm install'], { command: 'npm run dev', port: 3000, commandSource: 'package.json', portSource: 'default' }],
    ['test-bun', ['bun install'], null],
  ])('%s', (repo, bootCommands, devServer) => {
    const setup = fixture(repo)
    expect(setup.bootCommands.value.split('\n')).toEqual(bootCommands)
    expect(setup.devServer).toEqual(devServer)
  })

  it('suggests a database only where a repo without ddev names one', () => {
    expect(fixture('test-nextjs').database).toEqual({ value: 'postgres:17', source: '.env.example' })
    for (const repo of ['test-no-ddev', 'test-bun', 'test-kirby-mise', 'test-laravel', 'test-shopware']) expect(fixture(repo).database, repo).toBeNull()
  })

  it('finds the env example, with the connection of the repo\'s own ddev database', () => {
    const shopware = fixture('test-shopware').envExample
    expect(shopware?.file).toBe('.env.dist')
    expect(shopware?.vars).toContainEqual({ key: 'DATABASE_URL', value: 'mysql://db:db@db:3306/db' })
    expect(shopware?.vars).toContainEqual({ key: 'APP_SECRET', value: '' })
    // Statamic keeps SQLite, because its ddev config leaves the settings to the repo.
    expect(fixture('test-statamic').envExample?.vars).toContainEqual({ key: 'DB_CONNECTION', value: 'sqlite' })
    expect(fixture('test-typo3').envExample).toBeNull()
  })
})

describe('boot commands', () => {
  it('names the files they come from', () => {
    expect(fixture('test-laravel').bootCommands.sources).toEqual(['composer.json', 'package-lock.json', 'package.json'])
    expect(fixture('test-no-ddev').bootCommands.sources).toEqual(['package.json'])
  })

  it('installs no Composer packages where composer.json only names a PHP version', () => {
    expect(guess({ 'composer.json': { require: { 'php': '^8.2', 'ext-intl': '*' } } }).bootCommands).toEqual({ value: '', sources: [] })
    expect(guess({ 'composer.json': { 'require-dev': { 'phpunit/phpunit': '^12' } } }).bootCommands.value).toBe('composer install')
    expect(guess({ 'composer.json': { autoload: { 'psr-4': { 'App\\': 'src/' } } } }).bootCommands.value).toBe('composer install')
  })

  it('does not take a watcher for the build', () => {
    const ddev = { '.ddev/config.yaml': 'name: demo\n' }
    expect(guess({ ...ddev, 'package.json': { scripts: { build: 'vite build --watch', production: 'mix --production' } } }).bootCommands.value)
      .toBe('ddev npm install\nddev npm run production')
  })

  it('leaves out drush where the repo does not bring it', () => {
    expect(guess({ '.ddev/config.yaml': 'name: demo\n', 'composer.json': { require: { 'drupal/core-recommended': '^11' } } }).bootCommands.value).toBe('ddev composer install')
  })

  it('migrates Laravel only with a database to migrate', () => {
    const laravel = { 'composer.json': { require: { 'laravel/framework': '^13' } } }
    expect(guess({ ...laravel, '.env.example': 'DB_CONNECTION=sqlite' }).bootCommands.value).toContain('php artisan migrate --force')
    expect(guess({ ...laravel, '.env.example': 'DB_CONNECTION=pgsql' }).bootCommands.value).toContain('php artisan migrate --force')
    expect(guess({ ...laravel, '.ddev/config.yaml': 'name: demo\nomit_containers: [db]\n' }).bootCommands.value).not.toContain('migrate')
  })

  it('asks a PostgreSQL database with psql', () => {
    const typo3 = { '.ddev/config.yaml': 'name: demo\ndatabase:\n  type: postgres\n  version: "17"\n', 'composer.json': { require: { 'typo3/cms-core': '^13' } } }
    expect(guess(typo3).bootCommands.value).toContain('if ddev psql -c \'SELECT 1 FROM be_users LIMIT 1\'; then')
    const generated = { 'composer.json': typo3['composer.json'], '.env.example': 'DATABASE_URL=postgresql://localhost/app' }
    expect(guess(generated).bootCommands.value).toContain('if psql -c \'SELECT 1 FROM be_users LIMIT 1\'; then vendor/bin/typo3')
    expect(guess({ ...generated, 'knecht.yaml': 'stack:\n  database: mysql:8.4\n' }).bootCommands.value).toContain('if mysql -e')
  })

  it('survives broken files', () => {
    expect(guess({ 'composer.json': '{', 'package.json': '{ "scripts": 3', '.ddev/config.yaml': 'name: [' }).bootCommands.value).toBe('ddev npm install')
  })
})

describe('what knecht.yaml sets', () => {
  it('is never guessed', () => {
    const setup = guess({
      'knecht.yaml': 'stack:\n  database: mysql:8.4\nbootCommands:\n  - make setup\ndevServer:\n  command: make dev\n  port: 4000\n',
      'package.json': { scripts: { dev: 'vite' } },
      '.env.example': 'DB_CONNECTION=pgsql',
    })
    expect(setup).toMatchObject({ bootCommands: { value: '', sources: [] }, devServer: null, database: null })
  })

  it('decides the package manager of the guessed commands', () => {
    const setup = guess({ 'knecht.yaml': 'stack:\n  packageManager: yarn\n', 'package.json': { scripts: { dev: 'vite' } }, 'package-lock.json': '{}' })
    expect(setup.bootCommands).toEqual({ value: 'yarn install', sources: ['knecht.yaml'] })
    expect(setup.devServer?.command).toBe('yarn run dev')
  })
})

describe('dev server command', () => {
  const devServer = (scripts: Record<string, string>) => guess({ 'package.json': { scripts } }).devServer

  it.each([
    ['vite --host', 5173],
    ['vp dev', 5173],
    ['cross-env NODE_ENV=development vite serve', 5173],
    ['npx vite', 5173],
    ['pnpm exec nuxt dev', 3000],
    ['NODE_OPTIONS=\'--inspect --no-warnings\' next dev --turbopack', 3000],
    ['dotenv run -q -- next dev --turbo', 3000],
    ['pnpm generate:styles && cross-env NODE_OPTIONS=--no-deprecation next dev', 3000],
    ['bunx --bun vite', 5173],
  ])('knows %s', (dev, expected) => {
    expect(devServer({ dev })).toMatchObject({ command: 'npm run dev', port: expected })
  })

  it.each([
    'mix', 'mix watch', 'mprocs', 'turbo dev', 'vite build --watch', 'vite preview', 'next build', 'next start', 'tsc --watch', 'bun --hot index.ts',
    'concurrently "vite" "php artisan serve"', 'vite & php -S localhost:8000', 'vite frontend', 'npm run missing', 'env-cmd vite', 'node server.js', '',
  ])('leaves %j alone', (dev) => {
    expect(devServer({ dev })).toBeNull()
  })

  it('follows a script that calls another one', () => {
    expect(devServer({ 'dev': 'npm run dev:web', 'dev:web': 'PORT=4000 next dev' })).toMatchObject({ command: 'npm run dev', port: 4000 })
    expect(devServer({ 'dev': 'pnpm dev:web -- --port 4001', 'dev:web': 'vite' })).toMatchObject({ port: 4001 })
    expect(devServer({ dev: 'npm run start', start: 'npm run dev' })).toBeNull()
  })

  it('takes start or serve when dev is no server', () => {
    expect(devServer({ dev: 'turbo dev', start: 'vite' })?.command).toBe('npm run start')
  })

  it('stays out of the way of a dev server the ddev config already runs', () => {
    const files = { 'package.json': { scripts: { dev: 'nuxt dev', build: 'nuxt build' } }, '.ddev/config.yaml': 'name: demo\nweb_extra_daemons:\n  - name: nuxt\n    command: npm run dev\n    directory: /var/www/html\n' }
    expect(guess(files).devServer).toBeNull()
    expect(guess(files).bootCommands.value).toBe('ddev npm install')
  })

  it('serves a Laravel app without ddev with artisan, and no other PHP app with its asset server', () => {
    const files = { 'package.json': { scripts: { dev: 'vite', build: 'vite build' } } }
    expect(guess({ ...files, 'composer.json': { require: { 'statamic/cms': '^6', 'laravel/framework': '^13' } } }).devServer)
      .toEqual({ command: 'php artisan serve', port: 8000, commandSource: 'composer.json', portSource: 'default' })
    expect(guess({ ...files, 'composer.json': { require: { 'getkirby/cms': '^5' } } }).devServer).toBeNull()
    expect(guess({ ...files, 'composer.json': { require: { 'acme/framework': '^1' } } }).devServer).toBeNull()
  })
})

describe('dev server port', () => {
  it('takes the script\'s flag over the config', () => {
    const script = (dev: string) => port({ 'package.json': { scripts: { dev } }, 'vite.config.ts': 'export default { server: { port: 3000 } }' })
    expect(script('vite --port 4000')).toBe(4000)
    expect(script('vite --port=4000')).toBe(4000)
    expect(port({ 'package.json': { scripts: { dev: 'next dev -p 4000' } } })).toBe(4000)
    expect(script('vite --port $PORT')).toBeNull()
  })

  it.each([
    ['a plain number', 'export default { server: { host: true, port: 3000 } }', 3000],
    ['the server block, not its neighbours', 'export default { preview: { port: 1111 }, server: { hmr: { port: 2222 }, proxy: { "/api": { port: 4444 } }, port: 3000 } }', 3000],
    ['no commented-out port', 'export default { /* server: { port: 1111 }, */ server: {\n // port: 2222,\n port: 3000 } }', 3000],
    ['a port after strings and expressions with braces', 'export default { server: { origin: `https://${host}:5173`, cors: { origin: /https?:\\/\\/([^/"\']+)(:\\d+)?$/ }, x: "}", port: 3000 } }', 3000],
    ['a constant', 'const port: number = 3000\nexport default { server: { port, strictPort: true } }', 3000],
    ['a fallback of an unset variable', 'export default { server: { port: Number(process.env.VITE_PORT ?? 3000) } }', 3000],
    ['a port in a function\'s result', 'export default defineConfig(({ mode }) => { const env = loadEnv(mode, "."); return { server: { port: parseInt(env.VITE_PORT || "3000", 10) } } })', 3000],
    ['the default without a port', 'export default { server: { host: true } }', 5173],
    ['the default when only the preview has a port', 'export default { preview: { port: 3000 } }', 5173],
    ['the default next to a plugin that is handed the server', 'const { server } = tools\nexport default { plugins: [{ configureServer(server: ViteDevServer) {}, handleHotUpdate({ file, server }) { log(file, server, 1); server.ws.send({ type: "full-reload" }) }, hotUpdate: ({ server }) => reload(server) }] }', 5173],
    ['nothing for a block from elsewhere', 'export default { server: serverOptions, plugins: [] }', null],
    ['nothing for a port it cannot read', 'export default { server: { port: findPort() } }', null],
    ['nothing for a block it cannot read', 'import server from "./server"\nexport default { server }', null],
  ])('reads %s', (_, config, expected) => {
    expect(port(withVite(config))).toBe(expected)
  })

  it('fills a variable of the config from the env example', () => {
    const setup = guess(withVite('export default { server: { port: Number(process.env.VITE_PORT ?? 3000) } }', { '.env.example': 'VITE_PORT=4000' }))
    expect(setup.devServer).toMatchObject({ port: 4000, portSource: 'vite.config.ts' })
  })

  it('knows that Next.js and Nuxt read PORT and Vite does not', () => {
    const files = (dev: string) => ({ 'package.json': { scripts: { dev } }, '.env.example': 'PORT=4000' })
    expect(guess(files('next dev')).devServer).toMatchObject({ port: 4000, portSource: '.env.example' })
    expect(port(files('nuxt dev'))).toBe(4000)
    expect(port(files('vite'))).toBe(5173)
  })

  it('reads devServer.port of a Nuxt config, not the one of its Vite', () => {
    const nuxt = (config: string) => port({ 'package.json': { scripts: { dev: 'nuxt dev' } }, 'nuxt.config.ts': config })
    expect(nuxt('export default defineNuxtConfig({ vite: { server: { port: 1111 } }, devServer: { port: 4000 } })')).toBe(4000)
    expect(nuxt('export default defineNuxtConfig({ vite: { server: { port: 1111 } } })')).toBe(3000)
  })

  it('falls back to the port the ddev config exposes', () => {
    const exposed = (...ports: [string, number][]) => ({ '.ddev/config.yaml': `name: demo\nweb_extra_exposed_ports:\n${ports.map(([name, p]) => `  - name: ${name}\n    container_port: ${p}\n`).join('')}` })
    expect(guess(withVite('export default {}', exposed(['node', 3000]))).devServer).toMatchObject({ port: 3000, portSource: '.ddev/config.yaml' })
    expect(port(withVite('export default {}', exposed(['mail', 8026], ['vite', 3000])))).toBe(3000)
    expect(port(withVite('export default {}', exposed(['mail', 8026], ['docs', 3000])))).toBe(5173)
    expect(port(withVite('export default { server: { port: findPort() } }', exposed(['vite', 3000])))).toBe(3000)
  })

  it('never takes the port Knecht forwards the preview on', () => {
    expect(port(withVite('export default { server: { port: 41000 } }'))).toBeNull()
  })
})

describe('a huge file', () => {
  const huge = (text: string) => text.repeat(Math.ceil(1_000_000 / text.length))
  const dev = (script: string) => ({ 'package.json': { scripts: { dev: script } } })

  it.each<[string, Files]>([
    ['config full of blocks', withVite(`export default {${huge('server: { ')}`)],
    ['config full of names', withVite(`export default {${huge('server, ')}`)],
    ['env example full of open quotes', { '.env.example': huge('a-b="x\n') }],
    ['env example with one open quote', { '.env.example': `A="${huge('x\n')}` }],
    ['env example full of escaped quotes', { '.env.example': huge('a-b="\\"\n') }],
    ['Prisma schema', { 'prisma/schema.prisma': huge('datasource db { ') }],
    ['dev script full of variables', dev(huge('A=b '))],
    ['dev script full of quotes', dev(huge('vite " '))],
  ])('does not hold up the server: %s', (_, files) => {
    const start = performance.now()
    expect(guess(files).devServer).toBeNull()
    expect(performance.now() - start).toBeLessThan(2000)
  })
})

describe('database', () => {
  const database = (files: Files) => guess(files).database

  it.each([
    ['DB_CONNECTION=mysql', 'mysql:8.4'],
    ['DB_CONNECTION=mariadb', 'mariadb:11.8'],
    ['CRAFT_DB_DRIVER=pgsql', 'postgres:17'],
    ['DATABASE_URL="postgresql://user:pass@localhost:5432/app?schema=public"', 'postgres:17'],
    ['POSTGRES_URL=', 'postgres:17'],
  ])('is suggested by %s', (line, value) => {
    expect(database({ '.env.example': line })).toEqual({ value, source: '.env.example' })
  })

  it.each(['DB_CONNECTION=sqlite', 'DATABASE_URL="file:./dev.db"', 'DATABASE_URI=mongodb://localhost/app', 'DATABASE_URL='])('is not suggested by %s', (line) => {
    expect(database({ '.env.example': line })).toBeNull()
  })

  it('takes the version of the compose file, and its type when nothing else names one', () => {
    const compose = (image: string) => ({ 'docker-compose.yml': `services:\n  cache:\n    image: redis:8\n  db:\n    image: ${image}\n` })
    expect(database(compose('postgres:16.3-alpine'))).toEqual({ value: 'postgres:16', source: 'docker-compose.yml' })
    expect(database(compose('mysql:8'))).toEqual({ value: 'mysql:8.4', source: 'docker-compose.yml' })
    expect(database(compose('postgres'))).toEqual({ value: 'postgres:17', source: 'docker-compose.yml' })
    expect(database(compose('mysql:5.7'))).toEqual({ value: 'mysql:8.4', source: 'docker-compose.yml' })
    expect(database({ ...compose('mariadb:10.11'), '.env.example': 'DB_CONNECTION=mysql' })).toEqual({ value: 'mariadb:10.11', source: 'docker-compose.yml' })
    expect(database({ ...compose('postgres:15'), '.env.example': 'DB_CONNECTION=mysql' })).toEqual({ value: 'mysql:8.4', source: '.env.example' })
    expect(database(compose('prometheuscommunity/postgres-exporter'))).toBeNull()
  })

  it('takes the provider of a Prisma schema', () => {
    expect(database({ 'prisma/schema.prisma': 'generator client {\n  provider = "prisma-client"\n}\n\ndatasource db {\n  provider = "postgresql"\n}\n' }))
      .toEqual({ value: 'postgres:17', source: 'prisma/schema.prisma' })
  })
})

describe('env example', () => {
  it('prefers the one for development, as the Craft starter ships it, and never reads .env', () => {
    expect(guess({ '.env.example.dev': 'CRAFT_ENVIRONMENT=dev', '.env.example.production': 'CRAFT_ENVIRONMENT=production', '.env': 'SECRET=x' }).envExample)
      .toEqual({ file: '.env.example.dev', vars: [{ key: 'CRAFT_ENVIRONMENT', value: 'dev' }] })
    expect(guess({ '.env': 'SECRET=x' }).envExample).toBeNull()
  })

  it('keeps the database values of a repo without ddev until the database is chosen', () => {
    expect(guess({ '.env.example': 'DB_CONNECTION=mysql\nDB_HOST=127.0.0.1' }).envExample?.vars)
      .toEqual([{ key: 'DB_CONNECTION', value: 'mysql' }, { key: 'DB_HOST', value: '127.0.0.1' }])
  })
})
