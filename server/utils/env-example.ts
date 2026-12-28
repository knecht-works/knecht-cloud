import { parseEnvText, type EnvVar } from '#shared/utils/env'
import type { ReadFile } from '#server/utils/env-detect'

export const ENV_EXAMPLE_FILES = ['.env.example.dev', '.env.example', '.env.dist', '.env.sample']

const OWN_MACHINE = /\b(?:localhost|127\.0\.0\.1)\b/
const DATABASE_KEY = /(?:^|_)(?:DB|DATABASE|MYSQL|POSTGRES)(?:_|$)/
const CONTAINER_DATABASE = /^db$|@db\b|^(?:file|sqlite):/

// In the container, an address on the developer's machine would break the app.
export function suggestEnvVars(read: ReadFile): EnvVar[] {
  const vars = ENV_EXAMPLE_FILES.map(file => parseEnvText(read(file) ?? '')).find(found => found.length) ?? []
  const databaseFits = vars.some(v => DATABASE_KEY.test(v.key) && CONTAINER_DATABASE.test(v.value))
  const fitting = vars.filter(v => !OWN_MACHINE.test(v.value) && (databaseFits || !DATABASE_KEY.test(v.key)))
  return [...fitting.filter(v => !v.value), ...fitting.filter(v => v.value)]
}
