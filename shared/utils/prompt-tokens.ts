export type PromptTokenKind = 'command' | 'skill' | 'agent' | 'variable'

export type PromptSegment
  = | { kind: 'text', text: string }
    | { kind: PromptTokenKind, name: string, text: string }

export interface PromptTokenNames {
  commands: Iterable<string>
  skills: Iterable<string>
  agents: Iterable<string>
  variables?: Iterable<string>
}

const CODE_RE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g
const COMMAND_RE = /^\/([\w@+-][\w.@+/:-]*)(?=\s|$)/
const VARIABLE_RE = /\{\{\s*([\w.]+)\s*\}\}/g
// A token ends at whitespace or punctuation, so "/var/www" and "@scope/pkg" never become one.
const TOKEN_RE = /(?<=^|\s)([/@])([\w-]+)(?=$|[\s.,;:!?)])/g

// The one reading of a prompt that the composer, the transcript and the server share.
// A command counts only at the very start; skills and agents anywhere. Unknown names and code stay text.
// A variable is filled in everywhere, so it counts in code too.
// skipEndingAt leaves the token that ends at the caret alone, so a name still being typed never turns into a chip.
export function splitPromptTokens(text: string, names: PromptTokenNames, opts: { skipEndingAt?: number } = {}): PromptSegment[] {
  const commands = new Set(names.commands)
  const skills = new Set(names.skills)
  const agents = new Set(names.agents)
  const code = [...text.matchAll(CODE_RE)].map(m => [m.index, m.index + m[0].length] as const)
  const inCode = (at: number) => code.some(([start, end]) => at >= start && at < end)

  const tokens: { start: number, end: number, kind: PromptTokenKind, name: string }[] = []
  const command = COMMAND_RE.exec(text)
  if (command && commands.has(command[1]!)) tokens.push({ start: 0, end: command[0].length, kind: 'command', name: command[1]! })
  for (const match of text.matchAll(TOKEN_RE)) {
    const name = match[2]!
    const start = match.index
    const end = start + match[0].length
    if (tokens[0]?.start === 0 && start < tokens[0].end) continue
    if (inCode(start) || end === opts.skipEndingAt) continue
    const kind = match[1] === '@' ? (agents.has(name) ? 'agent' : null) : (skills.has(name) ? 'skill' : null)
    if (kind) tokens.push({ start, end, kind, name })
  }
  if (tokens[0]?.kind === 'command' && tokens[0].end === opts.skipEndingAt) tokens.shift()
  const variables = new Set(names.variables)
  for (const match of text.matchAll(VARIABLE_RE)) {
    if (variables.has(match[1]!)) tokens.push({ start: match.index, end: match.index + match[0].length, kind: 'variable', name: match[1]! })
  }
  tokens.sort((a, b) => a.start - b.start)

  const segments: PromptSegment[] = []
  let last = 0
  for (const token of tokens) {
    if (token.start > last) segments.push({ kind: 'text', text: text.slice(last, token.start) })
    segments.push({ kind: token.kind, name: token.name, text: text.slice(token.start, token.end) })
    last = token.end
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) })
  return segments
}

const agentTokens = (prompt: string, name: string) => splitPromptTokens(prompt, { commands: [], skills: [], agents: [name] })

export function promptCallsAgent(prompt: string, name: string): boolean {
  return agentTokens(prompt, name).some(s => s.kind === 'agent')
}

export function renameAgentInPrompt(prompt: string, oldName: string, newName: string): string {
  return agentTokens(prompt, oldName).map(s => s.kind === 'agent' ? `@${newName}` : s.text).join('')
}
