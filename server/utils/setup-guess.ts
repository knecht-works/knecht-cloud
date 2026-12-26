import { parse } from 'yaml'
import { parseEnvText, type EnvVar } from '#shared/utils/env'
import { DDEV_DATABASES, resolveEnv, type DatabaseType, type DdevDatabase, type ResolvedEnv } from '#shared/utils/env-spec'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { databaseTypeOf, withContainerDatabase } from '#shared/utils/container-database'
import type { SetupGuess } from '#shared/utils/setup'
import { portFlag, readDevScript, type DevScript, type DevTool, type Scripts } from '#server/utils/dev-script'
import { detectEnv, ENV_DETECT_FILES, parseDdevConfig, repoShipsDdevConfig, type DdevConfigFile, type ReadFile } from '#server/utils/env-detect'
import { detectFramework } from '#server/utils/framework'
import { readConfigPort } from '#server/utils/js-config'

const ENV_EXAMPLE_FILES = ['.env.example.dev', '.env.example', '.env.dist', '.env.sample', '.env.template', '.env.local.example']
const CONFIG_FILES: Record<DevTool, string[]> = {
  vite: ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts'],
  nuxt: ['nuxt.config.ts', 'nuxt.config.js'],
  next: [],
}
const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']
const PRISMA_SCHEMA = 'prisma/schema.prisma'

export const SETUP_FILES: string[] = [
  ...ENV_DETECT_FILES,
  ...ENV_EXAMPLE_FILES,
  ...Object.values(CONFIG_FILES).flat(),
  ...COMPOSE_FILES,
  PRISMA_SCHEMA,
]

const DEFAULT_PORTS: Record<DevTool, number> = { vite: 5173, nuxt: 3000, next: 3000 }
const DEFAULT_DATABASES: Record<DatabaseType, DdevDatabase> = { mysql: 'mysql:8.4', mariadb: 'mariadb:11.8', postgres: 'postgres:17' }

interface Repo {
  read: ReadFile
  env: ResolvedEnv
  ddev: DdevConfigFile | null
  framework: string | null
  composer: Record<string, object | undefined> | null
  scripts: Scripts | null
  example: { file: string, vars: EnvVar[] } | null
}

/** What the repo's files say about its setup. A field stays empty where no rule applies or where knecht.yaml sets it. */
export function guessSetup(read: ReadFile): SetupGuess {
  const detected = detectEnv(read)
  const ddevText = read('.ddev/config.yaml')
  const composer = readJson(read, 'composer.json')
  const pkg = readJson(read, 'package.json')
  const framework = detectFramework(read)
  const repo: Repo = {
    read,
    env: resolveEnv(detected, {}),
    ddev: repoShipsDdevConfig(ddevText) ? parseDdevConfig(ddevText) : null,
    framework: framework?.composer ? framework.id : null,
    composer,
    scripts: pkg && stringEntries(pkg.scripts),
    example: readExample(read),
  }
  const fixed = detected.repoConfig ?? {}
  const database = repo.env.source === 'generated' ? guessDatabase(repo) : null
  return {
    bootCommands: fixed.bootCommands === undefined ? guessBootCommands(repo, database) : { value: '', sources: [] },
    devServer: fixed.devServer === undefined ? guessDevServer(repo) : null,
    database: fixed.database === undefined ? database : null,
    envExample: repo.example && { file: repo.example.file, vars: withContainerDatabase(repo.example.vars, ddevDatabase(repo)) },
  }
}

function readJson(read: ReadFile, path: string): Record<string, object> | null {
  try {
    const json: unknown = JSON.parse(read(path) ?? 'null')
    return json && typeof json === 'object' ? json as Record<string, object> : null
  }
  catch {
    return null
  }
}

function stringEntries(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'))
}

function readExample(read: ReadFile): Repo['example'] {
  for (const file of ENV_EXAMPLE_FILES) {
    const vars = parseEnvText(read(file) ?? '')
    if (vars.length) return { file, vars }
  }
  return null
}

const exampleValue = (repo: Repo, key: string) => repo.example?.vars.find(v => v.key === key)?.value

const usesSqlite = (repo: Repo) => databaseTypeOf(exampleValue(repo, 'DB_CONNECTION') ?? '') === 'sqlite'

function ddevDatabase(repo: Repo): DatabaseType | null {
  if (!repo.ddev?.hasDb || (usesSqlite(repo) && !repo.ddev.managesSettings)) return null
  const type = databaseTypeOf(repo.ddev.dbType ?? 'mariadb')
  return type === 'sqlite' || type === 'other' ? null : type
}

function guessBootCommands(repo: Repo, database: SetupGuess['database']): SetupGuess['bootCommands'] {
  const { env, composer, scripts, read } = repo
  const run = env.source === 'ddev' ? (command: string) => `ddev ${command}` : (command: string) => command
  const steps: { command: string, source: string }[] = []
  if (installsPackages(composer)) steps.push({ command: run('composer install'), source: 'composer.json' })
  if (read('package.json') !== null) {
    const { value: { name }, source } = env.packageManager
    steps.push({ command: run(`${name} install`), source: source === 'default' ? 'package.json' : source })
    const build = needsBuild(repo) && buildScript(scripts ?? {})
    if (build) steps.push({ command: run(`${name} run ${build}`), source: 'package.json' })
  }
  const step = frameworkStep(repo, database)
  if (step) steps.push({ command: step, source: 'composer.json' })
  return { value: steps.map(s => s.command).join('\n'), sources: [...new Set(steps.map(s => s.source))] }
}

const packages = (composer: Repo['composer']) => Object.keys({ ...composer?.require, ...composer?.['require-dev'] }).filter(name => name.includes('/'))

const requires = (composer: Repo['composer'], name: string) => packages(composer).includes(name)

// Without a real package or autoloading, install would only leave a vendor folder and a lock file in the checkout.
const installsPackages = (composer: Repo['composer']) => packages(composer).length > 0 || !!composer?.autoload

// Vite only compiles assets where PHP renders the pages; Nuxt and Next.js serve their own.
function phpServesPages(repo: Repo): boolean {
  return repo.framework !== null || (installsPackages(repo.composer) && (findDevScript(repo)?.script.tool ?? 'vite') === 'vite')
}

function needsBuild(repo: Repo): boolean {
  if (repo.env.source === 'generated') return phpServesPages(repo)
  const dev = findDevScript(repo)
  return !(runsAsDaemon(repo) && dev && dev.script.tool !== 'vite')
}

function buildScript(scripts: Scripts): string | null {
  return ['build', 'production', 'prod'].find(name => scripts[name] && !/(?:^|\s)-{0,2}watch\b/.test(scripts[name])) ?? null
}

// Every step must hold on an empty database as well as on an imported dump.
function frameworkStep(repo: Repo, database: SetupGuess['database']): string | null {
  const { env, composer, framework } = repo
  const ddev = env.source === 'ddev'
  const tool = (name: string, path: string) => ddev ? `ddev ${name}` : path
  switch (framework) {
    case 'craftcms': {
      const craft = tool('craft', 'php craft')
      return `if ${craft} install/check; then ${craft} up --noBackup; fi`
    }
    case 'laravel':
    case 'statamic':
      return env.hasDb.value || database || usesSqlite(repo) ? `${tool('artisan', 'php artisan')} migrate --force` : null
    case 'drupal': {
      if (!requires(composer, 'drush/drush')) return null
      const drush = tool('drush', 'vendor/bin/drush')
      return `if ${drush} status --field=bootstrap | grep -q Successful; then ${drush} updatedb -y && ${drush} cr; fi`
    }
    case 'typo3': {
      const type = ddev ? ddevDatabase(repo) : env.database.value ?? database?.value
      const sql = type?.startsWith('postgres') ? 'psql -c' : 'mysql -e'
      const typo3 = tool('typo3', 'vendor/bin/typo3')
      // Cached pages come with the database, but the CSS files they link to do not.
      return `if ${ddev ? 'ddev ' : ''}${sql} 'SELECT 1 FROM be_users LIMIT 1'; then ${typo3} extension:setup && ${typo3} cache:flush; fi`
    }
    case 'shopware6': {
      const console = tool('console', 'bin/console')
      // Shopware sends every page to its installer until this git-ignored file exists.
      return `if ${console} system:is-installed; then touch install.lock && ${console} system:update:finish; fi`
    }
    default:
      return null
  }
}

function findDevScript({ scripts }: Repo): { name: string, script: DevScript } | null {
  for (const name of ['dev', 'start', 'serve']) {
    const script = scripts?.[name] ? readDevScript(scripts[name], scripts) : null
    if (script) return { name, script }
  }
  return null
}

function runsAsDaemon({ ddev }: Repo): boolean {
  return ddev?.daemons.some(command => /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve)|vite|vp|nuxt|nuxi|next)\b/.test(command)) ?? false
}

function guessDevServer(repo: Repo): SetupGuess['devServer'] {
  if (repo.env.source === 'generated' && phpServesPages(repo)) {
    if (!requires(repo.composer, 'laravel/framework')) return null
    return { command: 'php artisan serve', port: 8000, commandSource: 'composer.json', portSource: 'default' }
  }
  const dev = findDevScript(repo)
  if (!dev || runsAsDaemon(repo)) return null
  const port = devServerPort(repo, dev.script)
  if (!port || port.value > 65535 || port.value === PREVIEW_FORWARD_PORT) return null
  return { command: `${repo.env.packageManager.value.name} run ${dev.name}`, port: port.value, commandSource: 'package.json', portSource: port.source }
}

function devServerPort(repo: Repo, script: DevScript): { value: number, source: string } | null {
  const flag = portFlag(script)
  if (flag !== null) {
    const value = /^\d{2,5}$/.exec(flag)?.[0]
    return value ? { value: Number(value), source: 'package.json' } : null
  }
  const env = new Map([...(repo.example?.vars ?? []).map(v => [v.key, v.value] as const), ...script.env])
  // Vite reads no PORT of its own.
  for (const key of script.tool === 'nuxt' ? ['NUXT_PORT', 'PORT'] : script.tool === 'next' ? ['PORT'] : []) {
    const value = env.get(key)
    if (value && /^\d{2,5}$/.test(value)) return { value: Number(value), source: script.env.has(key) ? 'package.json' : repo.example!.file }
  }
  const file = CONFIG_FILES[script.tool].find(path => repo.read(path) !== null)
  const otherConfig = script.args.some(arg => /^(?:-c|--config)(?:=|$)/.test(arg))
  const configured = otherConfig ? 'unreadable' : file ? readConfigPort(repo.read(file)!, script.tool === 'nuxt' ? 'devServer' : 'server', env) : 'unset'
  if (typeof configured === 'number') return { value: configured, source: file! }
  const exposed = exposedPort(repo.ddev?.extraPorts ?? [], script.tool)
  if (exposed) return { value: exposed, source: '.ddev/config.yaml' }
  return configured === 'unset' ? { value: DEFAULT_PORTS[script.tool], source: 'default' } : null
}

function exposedPort(ports: DdevConfigFile['extraPorts'], tool: DevTool): number | null {
  const named = ports.find(p => p.name.toLowerCase().includes(tool))
  return (named ?? (ports.length === 1 ? ports[0] : undefined))?.port ?? null
}

function guessDatabase(repo: Repo): SetupGuess['database'] {
  const image = composeDatabase(repo.read)
  const candidates = [
    { type: exampleDatabase(repo), source: repo.example?.file ?? '' },
    { type: image?.type ?? null, source: image?.file ?? '' },
    { type: prismaDatabase(repo.read), source: PRISMA_SCHEMA },
  ]
  for (const { type, source } of candidates) {
    if (!type) continue
    const sameFamily = image && (image.type === 'postgres') === (type === 'postgres')
    return sameFamily && image.database ? { value: image.database, source: image.file } : { value: DEFAULT_DATABASES[type], source }
  }
  return null
}

const asDatabaseType = (value: string | undefined): DatabaseType | null => {
  const type = databaseTypeOf(value ?? '')
  return type === 'sqlite' || type === 'other' ? null : type
}

function exampleDatabase(repo: Repo): DatabaseType | null {
  for (const key of ['DB_CONNECTION', 'CRAFT_DB_DRIVER', 'DATABASE_URL', 'DATABASE_URI', 'DB_URL', 'POSTGRES_URL', 'MYSQL_URL']) {
    const value = exampleValue(repo, key)
    const type = value === undefined ? null : asDatabaseType(value || key)
    if (type) return type
  }
  return null
}

function composeDatabase(read: ReadFile): { file: string, type: DatabaseType, database: DdevDatabase | null } | null {
  for (const file of COMPOSE_FILES) {
    for (const image of composeImages(read(file))) {
      const [, name, tag = ''] = /(?:^|\/)(postgres|postgresql|postgis|pgvector|mysql|mysql-server|mariadb)(?::(.*))?$/.exec(image) ?? []
      if (!name) continue
      const type = asDatabaseType(name) ?? 'postgres'
      return { file, type, database: supportedVersion(type, tag) }
    }
  }
  return null
}

function composeImages(text: string | null): string[] {
  try {
    const { services } = parse(text ?? '') as { services: Record<string, { image?: unknown }> }
    return Object.values(services).flatMap(s => typeof s?.image === 'string' ? [s.image] : [])
  }
  catch {
    return []
  }
}

function supportedVersion(type: DatabaseType, tag: string): DdevDatabase | null {
  const [, major, minor] = /^(?:pg)?(\d+)(?:\.(\d+))?/.exec(tag) ?? []
  if (!major) return null
  const exact = DDEV_DATABASES.find(d => d === `${type}:${major}.${minor}` || d === `${type}:${major}`)
  return exact ?? (minor ? null : DDEV_DATABASES.find(d => d.startsWith(`${type}:${major}.`)) ?? null)
}

function prismaDatabase(read: ReadFile): DatabaseType | null {
  return asDatabaseType(/datasource\s+\w+\s*\{[^{}]*?\bprovider\s*=\s*"(\w+)"/.exec(read(PRISMA_SCHEMA) ?? '')?.[1])
}
