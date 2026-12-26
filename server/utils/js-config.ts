export type ConfigPort = number | 'unset' | 'unreadable'

// The scan below takes quadratic time, and a large file would block the server for everyone.
const MAX_CONFIG_LENGTH = 32_000

/** The `port` in the `block` object of a JS or TS config file, read as text and never executed. */
export function readConfigPort(source: string, block: 'server' | 'devServer', env: Map<string, string>): ConfigPort {
  if (source.length > MAX_CONFIG_LENGTH) return 'unreadable'
  const code = maskNonCode(source)
  let found: ConfigPort = 'unset'
  for (const match of code.matchAll(new RegExp(`(?<![\\w.$])${block}\\s*(:\\s*\\{|[:,}])`, 'g'))) {
    if (!match[1]!.endsWith('{')) {
      if (found === 'unset' && isObjectProperty(code, match.index)) found = 'unreadable'
      continue
    }
    const expression = propertyOf(source, code, match.index + match[0].length, 'port')
    if (expression === null) continue
    return resolvePort(expression, source, code, env) ?? 'unreadable'
  }
  return found
}

// A plugin's `handleHotUpdate({ file, server })` or `(server: ViteDevServer) =>` names something else.
function isObjectProperty(code: string, index: number): boolean {
  let start = index - 1
  for (let depth = 0; start >= 0; start--) {
    if ('}])'.includes(code[start]!)) depth++
    else if ('{[('.includes(code[start]!) && depth-- === 0) break
  }
  if (code[start] !== '{') return false
  let end = index
  for (let depth = 0; end < code.length; end++) {
    if ('{[('.includes(code[end]!)) depth++
    else if ('}])'.includes(code[end]!) && depth-- === 0) break
  }
  const destructured = /^\s*(?:=(?!=)|from\b|:\s*\w|\)\s*(?:\{|=>|:))/
  return !destructured.test(code.slice(end + 1))
}

function propertyOf(source: string, code: string, start: number, name: string): string | null {
  let depth = 0
  let entry = start
  for (let i = start; i < code.length; i++) {
    const char = code[i]!
    if ('{[('.includes(char)) depth++
    else if (depth > 0 && '}])'.includes(char)) depth--
    else if (depth === 0 && (char === ',' || char === '}')) {
      const key = new RegExp(`^\\s*${name}\\s*(:|$)`).exec(code.slice(entry, i))
      if (key) return key[1] ? source.slice(entry + key[0].length, i).trim() : name
      if (char === '}') return null
      entry = i + 1
    }
  }
  return null
}

export function resolvePort(expression: string, source: string, code: string, env: Map<string, string>, depth = 0): number | null {
  if (depth > 5) return null
  const text = expression.trim()
  const resolve = (part: string) => resolvePort(part, source, code, env, depth + 1)
  const alternatives = text.replace(/^(?:Number|parseInt|Number\.parseInt)\(([\s\S]*?)(?:,\s*10\s*)?\)$/, '$1').split(/\?\?|\|\|/)
  if (alternatives.length > 1) {
    for (const part of alternatives) {
      const port = resolve(part.replace(/^[\s(]+|[\s)]+$/g, ''))
      if (port !== null) return port
    }
    return null
  }
  const value = alternatives[0]!.replace(/\s+as\s+\w+$/, '').trim()
  const literal = /^['"]?(\d{2,5})['"]?$/.exec(value)
  if (literal) return Number(literal[1])
  const variable = /^\+?(?:process\.env|import\.meta\.env|env)(?:\.(\w+)|\[['"](\w+)['"]\])$/.exec(value)
  if (variable) {
    const set = env.get(variable[1] ?? variable[2]!)
    return set && /^\d{2,5}$/.test(set) ? Number(set) : null
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(value)) return null
  const declared = new RegExp(`\\b(?:const|let|var)\\s+${value.replaceAll('$', '\\$')}\\s*(?::\\s*\\w+\\s*)?=\\s*`).exec(code)
  if (!declared) return null
  const from = declared.index + declared[0].length
  return resolve(source.slice(from).split(/[;\n]/, 1)[0]!)
}

const NON_CODE = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|(?<=(?:^|[(,=:[!&|?{};])\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/g

// Comments, strings and regular expressions become blanks of the same length, so every index still fits the source.
function maskNonCode(source: string): string {
  return source.replace(NON_CODE, text => text.replace(/[^\n]/g, ' '))
}
