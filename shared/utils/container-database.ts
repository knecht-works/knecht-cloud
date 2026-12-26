import type { EnvVar } from './env'
import type { DatabaseType, DdevDatabase } from './env-spec'

const URL_KEY = /^(?:(?:DATABASE|DB|MYSQL|MARIADB|POSTGRES|POSTGRESQL|PG)(?:_PRISMA)?_(?:URL|URI|DSN)(?:_NON_POOLING|_UNPOOLED)?|DIRECT_URL)$/
const PART_KEY = /^(?:CRAFT_DB_|DB_|DATABASE_|MYSQL_|MARIADB_|POSTGRES_|POSTGRESQL_|PG)(HOST|HOSTNAME|SERVER|PORT|DATABASE|NAME|DB|USER|USERNAME|PASSWORD|PASS)$/
const MYSQL_ONLY = /^(?:MYSQL|MARIADB)/
const POSTGRES_ONLY = /^(?:POSTGRES|PG)/
const LARAVEL_PARTS = ['HOST', 'PORT', 'DATABASE', 'USERNAME', 'PASSWORD']

export function databaseTypeOf(value: string): DatabaseType | 'sqlite' | 'other' | null {
  const name = /^([a-z][\w-]*)/i.exec(value.trim())?.[1]?.toLowerCase()
  if (!name) return null
  if (name.includes('mariadb')) return 'mariadb'
  if (name.includes('mysql')) return 'mysql'
  if (/^(?:pdo[-_])?(?:postgres|pgsql|pg$)/.test(name)) return 'postgres'
  return name === 'file' || name.includes('sqlite') ? 'sqlite' : 'other'
}

export const DEFAULT_DATABASES: Record<DatabaseType, DdevDatabase> = { mysql: 'mysql:8.4', mariadb: 'mariadb:11.8', postgres: 'postgres:17' }

export function containerType(value: string | null | undefined): DatabaseType | null {
  const type = databaseTypeOf(value ?? '')
  return type === 'sqlite' || type === 'other' ? null : type
}

/** The database the variables connect to; null when they name none that runs in a container. */
export function databaseOfVars(vars: EnvVar[]): DatabaseType | null {
  for (const key of ['DB_CONNECTION', 'CRAFT_DB_DRIVER', 'DATABASE_URL', 'DATABASE_URI', 'DB_URL', 'POSTGRES_URL', 'MYSQL_URL']) {
    const found = vars.find(v => v.key === key)
    const type = found && containerType(found.value || key)
    if (type) return type
  }
  return null
}

/** The variables with the host, port, name, user and password of the environment's database container. */
export function withContainerDatabase(vars: EnvVar[], database: DdevDatabase | DatabaseType | null): EnvVar[] {
  const connection = vars.find(v => v.key === 'DB_CONNECTION')?.value ?? ''
  if (!database || databaseTypeOf(connection) === 'other') return vars
  const postgres = database.startsWith('postgres')
  const port = postgres ? '5432' : '3306'
  const foreign = (key: string) => (postgres ? MYSQL_ONLY : POSTGRES_ONLY).test(key)

  const mapped = vars.map(({ key, value }) => {
    if (foreign(key)) return { key, value }
    if (URL_KEY.test(key)) return { key, value: containerUrl(key, value, postgres) }
    if (key === 'DB_CONNECTION' || key === 'CRAFT_DB_DRIVER') {
      const driver = postgres ? 'pgsql' : 'mysql'
      return { key, value: value === 'mariadb' && database.startsWith('mariadb') ? value : driver }
    }
    const part = PART_KEY.exec(key)?.[1]
    if (!part) return { key, value }
    return { key, value: part === 'PORT' ? port : 'db' }
  })

  // What an example leaves out or commented falls back to localhost in the app.
  const last = mapped.findLastIndex(v => v.key === 'DB_CONNECTION' || (v.key.startsWith('DB_') && PART_KEY.test(v.key)))
  if (last === -1) return mapped
  const has = (key: RegExp) => mapped.some(v => key.test(v.key))
  const missing = connection
    ? LARAVEL_PARTS.filter(part => !has(new RegExp(`^DB_${part}$`)))
    : has(/^DB_(?:HOST|HOSTNAME|SERVER)$/) ? [] : ['HOST']
  return mapped.toSpliced(last + 1, 0, ...missing.map(part => ({ key: `DB_${part}`, value: part === 'PORT' ? port : 'db' })))
}

function containerUrl(key: string, value: string, postgres: boolean): string {
  // Laravel reads DB_URL before DB_HOST and its neighbours, so an empty one has to stay empty.
  if (!value) return key === 'DB_URL' ? value : `${postgres ? 'postgresql' : 'mysql'}://db:db@db:${postgres ? 5432 : 3306}/db`
  const type = databaseTypeOf(value)
  if (type === 'other' || type === null || (type !== 'sqlite' && !value.includes('://'))) return value
  const [, scheme, query] = /^([^:]*):[^?]*(\?.*)?$/s.exec(value) ?? []
  const same = type !== 'sqlite' && (type === 'postgres') === postgres
  const params = new URLSearchParams(same ? query : '')
  // The container speaks plain connections and has no pooler in front.
  for (const name of [...params.keys()]) if (/^(?:ssl|channel_binding|pgbouncer)/i.test(name)) params.delete(name)
  const kept = params.size ? `?${params}` : ''
  return `${same ? scheme : postgres ? 'postgresql' : 'mysql'}://db:db@db:${postgres ? 5432 : 3306}/db${kept}`
}
