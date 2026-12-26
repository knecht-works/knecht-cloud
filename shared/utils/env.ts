export interface EnvVar {
  key: string
  value: string
}

// A value the agent asked for because only a person has it.
export interface EnvRequest {
  key: string
  reason: string
}

export const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export const ENV_VARS_UNREADABLE = 'The env variables of this project cannot be read because NUXT_SESSION_PASSWORD changed. Set the old password again, or enter the variables again in the project settings.'

// A key keeps its place, a new one goes to the end.
export function mergeEnvVars(vars: EnvVar[], changed: EnvVar[]): EnvVar[] {
  const values = new Map(changed.map(v => [v.key, v.value]))
  const known = new Set(vars.map(v => v.key))
  return [
    ...vars.map(v => ({ key: v.key, value: values.get(v.key) ?? v.value })),
    ...[...values].filter(([key]) => !known.has(key)).map(([key, value]) => ({ key, value })),
  ]
}

// What still needs a value comes first, so nobody has to look for it.
export function emptyFirst(vars: EnvVar[]): EnvVar[] {
  return [...vars.filter(v => !v.value), ...vars.filter(v => v.value)]
}

export function envVarsToText(vars: EnvVar[]): string {
  return vars.map(v => `${v.key}=${quoteEnvValue(v.value)}`).join('\n')
}

// Quoted only where parsing the plain text back would change the value.
function quoteEnvValue(value: string): string {
  if (parseEnvValue(value) === value) return value
  if (!value.includes('"')) return `"${value}"`
  if (!value.includes('\'')) return `'${value}'`
  return value
}

export function parseEnvText(text: string): EnvVar[] {
  return text.split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const eq = line.indexOf('=')
      return { key: line.slice(0, eq).trim(), value: parseEnvValue(line.slice(eq + 1)) }
    })
    .filter(v => v.key)
}

// docker compose's env_file rule: a comment needs a space before its #, so `abc#123` stays whole,
// and a quoted value keeps everything inside its quotes.
function parseEnvValue(afterEquals: string): string {
  const raw = afterEquals.trim()
  const q = raw[0]
  if (q === '"' || q === '\'') {
    const close = raw.indexOf(q, 1)
    const rest = close > 0 ? raw.slice(close + 1) : null
    if (rest !== null && (rest.trim() === '' || /^\s+#/.test(rest))) return raw.slice(1, close)
  }
  const comment = afterEquals.search(/\s#/)
  return comment === -1 ? raw : afterEquals.slice(0, comment).trim()
}
