export interface EnvVar {
  key: string
  value: string
}

// A value the agent asked for because only a person has it.
export interface EnvRequest {
  key: string
  reason: string
  // A value the agent made up. It counts only once the user saves it.
  suggested?: string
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
  const candidates = [value, `"${value}"`, `'${value}'`, `"${value.replaceAll('"', '\\"')}"`]
  return candidates.find((text) => {
    const [first, ...rest] = parseEnvText(`KEY=${text}`)
    return first?.value === value && !rest.length
  }) ?? value
}

export function parseEnvText(text: string): EnvVar[] {
  const lines = text.split(/\r?\n/)
  const vars: EnvVar[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    const eq = line.indexOf('=')
    const key = line.slice(0, eq).replace(/^export\s+/, '').trim()
    if (line.startsWith('#') || eq < 1 || !key) continue
    const afterEquals = line.slice(eq + 1)
    const end = lastLineOfValue(lines, i, afterEquals)
    vars.push({ key, value: parseEnvValue([afterEquals, ...lines.slice(i + 1, end + 1)].join('\n')) })
    i = end
  }
  return vars
}

const ASSIGNMENT = /^\s*(?:export\s+)?[A-Za-z_]\w*=(?!=?\s*$)/

// A quote that never closes is a typo and must not swallow the variables below it. The last
// line of a PEM block may end in `=`, so only a name with a value counts as the next variable.
function lastLineOfValue(lines: string[], start: number, afterEquals: string): number {
  const quote = /^\s*(["'])/.exec(afterEquals)?.[1]
  if (!quote || quotedValue(afterEquals) !== null) return start
  const closing = quote === '"' ? /(?<!\\)"/ : /'/
  if (closing.test(afterEquals.trimStart().slice(1))) return start
  for (let i = start + 1; i < lines.length && !ASSIGNMENT.test(lines[i]!); i++) {
    if (quotedValue(quote + lines[i]) !== null) return i
    if (closing.test(lines[i]!)) return start
  }
  return start
}

// docker compose's env_file rule: a comment needs a space before its #, so `abc#123` stays whole,
// and a quoted value keeps everything inside its quotes.
function parseEnvValue(afterEquals: string): string {
  const quoted = quotedValue(afterEquals)
  if (quoted !== null) return quoted
  const comment = afterEquals.search(/\s#/)
  return (comment === -1 ? afterEquals : afterEquals.slice(0, comment)).trim()
}

function quotedValue(afterEquals: string): string | null {
  const match = /^\s*(?:"((?:\\"|[^"])*)"|'([^']*)')(?:\s+#.*|\s*)$/.exec(afterEquals)
  if (!match) return null
  return match[1]?.replaceAll('\\"', '"') ?? match[2]!
}
