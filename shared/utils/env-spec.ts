export type EnvKind = 'ddev' | 'generated'
export type UrlMode = 'env' | 'rewrite'

export const REPO_CONFIG_FILE = 'knecht.yaml'

export type EnvSource
  = | 'default'
    | 'setting'
    | typeof REPO_CONFIG_FILE
    | '.ddev/config.yaml'
    | 'composer.json'
    | 'mise.toml'
    | '.mise.toml'
    | '.tool-versions'
    | '.nvmrc'
    | 'package.json'
    | 'pnpm-lock.yaml'
    | 'yarn.lock'
    | 'bun.lock'
    | 'bun.lockb'
    | 'package-lock.json'

export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const
export type PackageManagerName = (typeof PACKAGE_MANAGERS)[number]
export interface PackageManager {
  name: PackageManagerName
  version: string | null
}

export interface EnvSpec {
  phpVersion: string
  nodeVersion: string
  packageManager: PackageManager
  hasDb: boolean
  database: DdevDatabase | null
  hosts: string[]
  devServer: string | null
  previewPort: number | null
  sharedFolders: string[]
  bootCommands: string
  urlMode: UrlMode
}

export interface ResolvedField<T> {
  value: T
  source: EnvSource
}

export type ResolvedFields = { [K in keyof EnvSpec]: ResolvedField<EnvSpec[K]> }

export interface ResolvedEnv extends ResolvedFields {
  source: EnvKind
}

export interface DetectedEnv {
  source: EnvKind
  fields: Partial<ResolvedFields>
  repoConfig?: RepoConfig
  configError?: string
  warnings: string[]
}

export interface EnvOverrides {
  phpVersion: string | null
  nodeVersion: string | null
  packageManager: PackageManagerName | null
  database: DdevDatabase | null
  devServer: string | null
  previewPort: number | null
  sharedFolders: string[]
  bootCommands: string
  urlMode: UrlMode
}

export type StackOverrides = Pick<EnvOverrides, 'phpVersion' | 'nodeVersion' | 'packageManager' | 'database'>

export type RepoConfig = { [K in keyof EnvOverrides]?: NonNullable<EnvOverrides[K]> }

// A repo's own ddev config defines these, so neither knecht.yaml nor a setting applies to them there.
export const STACK_SETTINGS: readonly (keyof EnvOverrides)[] = ['phpVersion', 'nodeVersion', 'packageManager', 'database']

// The PHP, Node and database versions of the ddev release in the Dockerfile; test/unit/ddev-version.test.ts fails on a bump.
export const DDEV_PHP_VERSIONS = ['5.6', '7.0', '7.1', '7.2', '7.3', '7.4', '8.0', '8.1', '8.2', '8.3', '8.4', '8.5', '8.6'] as const
export const DDEV_DEFAULT_PHP = '8.4'
export const DDEV_DEFAULT_NODE = '24'
const DDEV_DATABASE_VERSIONS = {
  mariadb: ['12.3', '11.8', '11.4', '10.11', '10.8', '10.7', '10.6', '10.5', '10.4', '10.3', '10.2', '10.1', '10.0'],
  mysql: ['9.7', '8.4', '8.0'],
  postgres: ['18', '17', '16', '15', '14', '13', '12', '11', '10', '9'],
} as const
export type DatabaseType = keyof typeof DDEV_DATABASE_VERSIONS
export type DdevDatabase = { [T in DatabaseType]: `${T}:${(typeof DDEV_DATABASE_VERSIONS)[T][number]}` }[DatabaseType]
export const DDEV_DATABASE_GROUPS = (Object.keys(DDEV_DATABASE_VERSIONS) as DatabaseType[])
  .map(type => DDEV_DATABASE_VERSIONS[type].map(version => `${type}:${version}` as DdevDatabase))
export const DDEV_DATABASES = DDEV_DATABASE_GROUPS.flat() as [DdevDatabase, ...DdevDatabase[]]

export const DATABASE_NAMES: Record<DatabaseType, string> = { mariadb: 'MariaDB', mysql: 'MySQL', postgres: 'PostgreSQL' }

export function formatDatabase(database: DdevDatabase): string {
  const [type, version] = database.split(':') as [DatabaseType, string]
  return `${DATABASE_NAMES[type]} ${version}`
}

// Written into every environment Knecht generates, so ddev's own default never applies there.
export const GENERATED_DEFAULT_NODE = '22'
export const NODE_LTS_MAJORS = ['24', '22', '20', '18'] as const

export const NODE_VERSION_PATTERN = /^\d+(\.\d+)?$/

export const GENERATED_ENV_DEFAULTS: EnvSpec = {
  phpVersion: DDEV_DEFAULT_PHP,
  nodeVersion: GENERATED_DEFAULT_NODE,
  packageManager: { name: 'npm', version: null },
  hasDb: false,
  database: null,
  hosts: [],
  devServer: null,
  previewPort: null,
  sharedFolders: [],
  bootCommands: '',
  urlMode: 'env',
}

export function projectDetectedEnv(env: { detected?: DetectedEnv } | null | undefined): DetectedEnv {
  return env?.detected ?? {
    source: 'ddev',
    fields: { hasDb: { value: true, source: '.ddev/config.yaml' } },
    warnings: [],
  }
}

// knecht.yaml wins, then the project's setting, then what the repo's other files show.
export function resolveEnv(detected: DetectedEnv, settings: Partial<EnvOverrides>): ResolvedEnv {
  const defaults: EnvSpec = detected.source === 'generated' ? GENERATED_ENV_DEFAULTS : { ...GENERATED_ENV_DEFAULTS, nodeVersion: DDEV_DEFAULT_NODE }
  const detect = <K extends keyof EnvSpec>(key: K): ResolvedField<EnvSpec[K]> =>
    detected.fields[key] ?? { value: defaults[key], source: 'default' }
  const chosen = <K extends keyof EnvOverrides>(key: K): ResolvedField<NonNullable<EnvOverrides[K]>> | null => {
    if (detected.source === 'ddev' && STACK_SETTINGS.includes(key)) return null
    const fromFile = detected.repoConfig?.[key]
    if (fromFile !== undefined) return { value: fromFile, source: REPO_CONFIG_FILE }
    const setting = settings[key]
    return setting == null ? null : { value: setting, source: 'setting' }
  }
  const database = chosen('database') ?? detect('database')
  const packageManager = chosen('packageManager')
  const detectedPm = detect('packageManager')
  return {
    source: detected.source,
    phpVersion: chosen('phpVersion') ?? detect('phpVersion'),
    nodeVersion: chosen('nodeVersion') ?? detect('nodeVersion'),
    packageManager: packageManager
      ? { value: { name: packageManager.value, version: detectedPm.value.name === packageManager.value ? detectedPm.value.version : null }, source: packageManager.source }
      : detectedPm,
    hasDb: database.value ? { value: true, source: database.source } : detect('hasDb'),
    database,
    hosts: detect('hosts'),
    devServer: chosen('devServer') ?? detect('devServer'),
    previewPort: chosen('previewPort') ?? detect('previewPort'),
    sharedFolders: chosen('sharedFolders') ?? detect('sharedFolders'),
    bootCommands: chosen('bootCommands') ?? detect('bootCommands'),
    // Without a ddev config there is no address of its own that Knecht could rewrite.
    urlMode: (detected.source === 'ddev' && chosen('urlMode')) || detect('urlMode'),
  }
}

export function projectEnv(project: Partial<EnvOverrides> & { ddevEnv: { detected?: DetectedEnv } | null }): ResolvedEnv {
  return resolveEnv(projectDetectedEnv(project.ddevEnv), project)
}

export function fromRepoConfig(field: ResolvedField<unknown>): boolean {
  return field.source === REPO_CONFIG_FILE
}

export function sourceLabel(source: EnvSource): string {
  return source === 'default' ? 'default' : `from ${source}`
}

export function formatPackageManager({ name, version }: PackageManager): string {
  return version ? `${name} ${version}` : name
}

export function formatEnvSummary(env: ResolvedEnv): string {
  const devServer = env.devServer.value
    ? `dev server '${env.devServer.value}' on port ${env.previewPort.value ?? '?'}`
    : 'no dev server'
  if (env.source === 'ddev') {
    const hosts = env.hosts.value.length ? `: hosts ${env.hosts.value.join(', ')}` : ''
    return `from .ddev/config.yaml${hosts}${env.devServer.value ? `${hosts ? ',' : ':'} ${devServer}` : ''}`
  }
  return [
    `generated: PHP ${env.phpVersion.value} ${sourceLabel(env.phpVersion.source)}`,
    `Node ${env.nodeVersion.value} ${sourceLabel(env.nodeVersion.source)}`,
    `${formatPackageManager(env.packageManager.value)} ${sourceLabel(env.packageManager.source)}`,
    env.database.value ? formatDatabase(env.database.value) : env.hasDb.value ? 'database' : 'no database',
    devServer,
  ].join(', ')
}
