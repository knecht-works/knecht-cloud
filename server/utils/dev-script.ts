export type DevTool = 'vite' | 'nuxt' | 'next'

export interface DevScript {
  tool: DevTool
  args: string[]
  env: Map<string, string>
}

export type Scripts = Record<string, string>

const RUNNERS = /^(?:npx|pnpx|bunx|pnpm|npm|yarn|bun)$/
const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/

// Far above a real script; reading one takes quadratic time.
const MAX_SCRIPT_LENGTH = 2000

/** What a script starts, when that is a dev server Knecht knows; null for watchers, process managers and anything unknown. */
export function readDevScript(command: string, scripts: Scripts, depth = 0): DevScript | null {
  if (depth > 5 || command.length > MAX_SCRIPT_LENGTH) return null
  const last = command.split('&&').at(-1)!
  if (/[|;&]/.test(last)) return null
  let words = [...last.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map(m => m[0].replace(/["']/g, ''))
  const env = new Map<string, string>()

  while (words.length) {
    const assignment = ASSIGNMENT.exec(words[0]!)
    if (assignment) {
      env.set(assignment[1]!, assignment[2]!)
      words = words.slice(1)
    }
    else if (words[0] === 'cross-env' || words[0] === 'exec') {
      words = words.slice(1)
    }
    else if (words[0] === 'dotenv' || words[0] === 'dotenvx' || words[0] === 'env-cmd') {
      if (!words.includes('--')) return null
      words = words.slice(words.indexOf('--') + 1)
    }
    else if (RUNNERS.test(words[0]!)) {
      let rest = words.slice(1)
      const runs = rest[0] === 'run'
      if (runs || rest[0] === 'exec' || rest[0] === '--bun') rest = rest.slice(1)
      if (rest[0] === '--bun') rest = rest.slice(1)
      const [name = '', ...args] = rest
      const script = scripts[name]
      if (script !== undefined) {
        const target = readDevScript(script, scripts, depth + 1)
        return target && { ...target, args: [...target.args, ...args.filter(a => a !== '--')], env: new Map([...env, ...target.env]) }
      }
      if (runs) return null
      words = rest
    }
    else {
      break
    }
  }

  const [bin, ...args] = words
  const [sub, ...rest] = args
  if (bin === 'vite') {
    if (sub === undefined || sub.startsWith('-')) return { tool: 'vite', args, env }
    return sub === 'dev' || sub === 'serve' ? { tool: 'vite', args: rest, env } : null
  }
  if (sub !== 'dev') return null
  if (bin === 'vp') return { tool: 'vite', args: rest, env }
  if (bin === 'nuxt' || bin === 'nuxi') return { tool: 'nuxt', args: rest, env }
  return bin === 'next' ? { tool: 'next', args: rest, env } : null
}

/** The value of a `--port` flag as written; null when there is none. */
export function portFlag({ tool, args }: DevScript): string | null {
  for (const [i, arg] of args.entries()) {
    if (arg === '--port' || (arg === '-p' && tool !== 'vite')) return args[i + 1] ?? ''
    const joined = tool === 'vite' ? /^--port=(.*)$/.exec(arg) : /^(?:--port=|-p=?)(\S+)$/.exec(arg)
    if (joined) return joined[1]!
  }
  return null
}
