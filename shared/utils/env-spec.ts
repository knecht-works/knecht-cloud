export type EnvKind = 'ddev' | 'generated'

export type EnvSource
  = | 'default'
    | 'setting'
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
  warnings: string[]
}

export interface EnvOverrides {
  phpVersion: string | null
  nodeVersion: string | null
  packageManager: PackageManagerName | null
  database: DdevDatabase | null
  devServer: string | null
  previewPort: number | null
}

// The PHP, Node and database versions of the ddev release in the Dockerfile; test/unit/ddev-version.test.ts fails on a bump.
export const DDEV_PHP_VERSIONS = ['5.6', '7.0', '7.1', '7.2', '7.3', '7.4', '8.0', '8.1', '8.2', '8.3', '8.4', '8.5', '8.6'] as const
export const DDEV_DEFAULT_PHP = '8.4'
export const DDEV_DEFAULT_NODE = '24'
const DDEV_DATABASE_VERSIONS = {
  mariadb: ['12.3', '11.8', '11.4', '10.11', '10.8', '10.7', '10.6', '10.5', '10.4', '10.3', '10.2', '10.1', '10.0'],
  mysql: ['9.7', '8.4', '8.0'],
  postgres: ['18', '17', '16', '15', '14', '13', '12', '11', '10', '9'],
} as const
type DatabaseType = keyof typeof DDEV_DATABASE_VERSIONS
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
}

export function projectDetectedEnv(env: { detected?: DetectedEnv } | null | undefined): DetectedEnv {
  return env?.detected ?? {
    source: 'ddev',
    fields: { hasDb: { value: true, source: '.ddev/config.yaml' } },
    warnings: [],
  }
}

export function resolveEnv(detected: DetectedEnv, overrides: EnvOverrides): ResolvedEnv {
  const defaults: EnvSpec = detected.source === 'generated' ? GENERATED_ENV_DEFAULTS : { ...GENERATED_ENV_DEFAULTS, nodeVersion: DDEV_DEFAULT_NODE }
  const detect = <K extends keyof EnvSpec>(key: K): ResolvedField<EnvSpec[K]> =>
    detected.fields[key] ?? { value: defaults[key], source: 'default' }
  const override = <K extends keyof EnvOverrides>(key: K, applies = true): ResolvedField<EnvSpec[K]> => {
    const value = overrides[key] as EnvSpec[K] | null
    return applies && value != null ? { value, source: 'setting' } : detect(key)
  }
  const generated = detected.source === 'generated'
  const packageManager = (): ResolvedField<PackageManager> => {
    const detectedPm = detect('packageManager')
    const name = overrides.packageManager
    if (!generated || name == null) return detectedPm
    return { value: { name, version: detectedPm.value.name === name ? detectedPm.value.version : null }, source: 'setting' }
  }
  return {
    source: detected.source,
    phpVersion: override('phpVersion', generated),
    nodeVersion: override('nodeVersion', generated),
    packageManager: packageManager(),
    hasDb: generated && overrides.database ? { value: true, source: 'setting' } : detect('hasDb'),
    database: override('database', generated),
    hosts: detect('hosts'),
    devServer: override('devServer'),
    previewPort: override('previewPort'),
  }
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
