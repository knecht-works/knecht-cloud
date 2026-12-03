export interface EnvVar {
  key: string
  value: string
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
