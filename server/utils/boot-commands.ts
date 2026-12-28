import semver from 'semver'
import { resolveEnv, type DetectedEnv } from '#shared/utils/env-spec'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import type { DdevConfigFile, ReadFile } from '#server/utils/env-detect'

export interface SuggestedDevServer {
  command: string
  port: number
}

// Stack-specific boot step appended after installing packages and building assets.
// Every command must be safe on both an empty database and an imported dump.
export const STACK_BOOT_COMMANDS: Record<string, (tool: (ddev: string, bin: string) => string) => string> = {
  craftcms: tool => `if ${tool('craft', 'php craft')} install/check; then ${tool('craft', 'php craft')} up --noBackup; fi`,
  craftcms6: tool => `if ${tool('artisan', 'php artisan')} craft:install:check; then ${tool('artisan', 'php artisan')} craft:up --noBackup; fi`,
  laravel: tool => `${tool('artisan', 'php artisan')} migrate --force`,
  statamic: tool => `${tool('artisan', 'php artisan')} migrate --force`,
  drupal: tool => `if ${tool('drush', 'vendor/bin/drush')} status --field=bootstrap | grep -q Successful; then ${tool('drush', 'vendor/bin/drush')} updatedb -y && ${tool('drush', 'vendor/bin/drush')} cr; fi`,
  typo3: tool => `if ${tool('mysql', 'mysql')} -e 'SELECT 1 FROM be_users LIMIT 1'; then ${tool('typo3', 'vendor/bin/typo3')} extension:setup && ${tool('typo3', 'vendor/bin/typo3')} cache:flush; fi`,
  shopware6: tool => `if ${tool('console', 'bin/console')} system:is-installed; then touch install.lock && ${tool('console', 'bin/console')} system:update:finish; fi`,
}

export const VITE_CONFIG_FILES = ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.mts']

const BUILD_SCRIPTS = ['build', 'production', 'prod'] as const
const DEV_SCRIPTS = ['dev', 'start', 'serve'] as const

const DEV_TOOLS: { name: string, defaultPort: number, matches: (script: string) => boolean }[] = [
  { name: 'vite', defaultPort: 5173, matches: s => (/\bvite\b/.test(s) && !/\bvite\s+(?:build|preview|optimize)\b/.test(s)) || /\bvp\s+dev\b/.test(s) },
  { name: 'nuxt', defaultPort: 3000, matches: s => /\b(?:nuxt|nuxi)\s+dev\b/.test(s) },
  { name: 'next', defaultPort: 3000, matches: s => /\bnext\s+dev\b/.test(s) },
]

export function suggestBootCommands(read: ReadFile, detected: DetectedEnv, framework: string | null): string {
  if (detected.repoConfig?.bootCommands !== undefined) return ''
  const env = resolveEnv(detected, {})
  const ddev = env.source === 'ddev'
  const run = (command: string) => ddev ? `ddev ${command}` : command
  const tool = (ddevName: string, bin: string) => ddev ? `ddev ${ddevName}` : bin
  const commands: string[] = []

  const composer = readJson(read, 'composer.json')
  const hasComposer = installsComposer(composer)
  if (hasComposer) commands.push(run('composer install'))

  if (read('package.json') !== null) {
    const pm = env.packageManager.value.name
    commands.push(run(`${pm} install`))
    const pkg = readJson(read, 'package.json')
    const build = (ddev || hasComposer) && findBuildScript(pkg?.scripts)
    if (build) commands.push(run(`${pm} run ${build}`))
  }

  const stack = framework === 'craftcms' && runsOnLaravel(composer) ? 'craftcms6' : framework
  const stackStep = stack ? STACK_BOOT_COMMANDS[stack]?.(tool) : undefined
  if (stackStep) commands.push(stackStep)

  return commands.join('\n')
}

export function suggestDevServer(read: ReadFile, detected: DetectedEnv, ddev: DdevConfigFile | null): SuggestedDevServer | null {
  if (detected.repoConfig?.devServer !== undefined || ddev?.daemons.some(runsDevServer)) return null
  const composer = readJson(read, 'composer.json')
  const record = (readJson(read, 'package.json')?.scripts ?? {}) as Record<string, unknown>

  for (const scriptName of DEV_SCRIPTS) {
    const script = record[scriptName]
    if (typeof script !== 'string') continue
    const tool = DEV_TOOLS.find(t => t.matches(script))
    if (!tool) continue
    // Without ddev, the dev server is what the preview shows, and there Vite only serves the assets of a PHP app.
    if (tool.name === 'vite' && detected.source === 'generated' && installsComposer(composer)) break
    const port = scriptPort(script) ?? (tool.name === 'vite' ? viteConfigPort(read) : null) ?? ddevPort(ddev, tool.name) ?? tool.defaultPort
    if (port < 1 || port > 65535 || port === PREVIEW_FORWARD_PORT) return null
    const pm = resolveEnv(detected, {}).packageManager.value.name
    return { command: `${pm} run ${scriptName}`, port }
  }
  const laravel = detected.source === 'generated' && !!(composer?.require as Record<string, unknown> | undefined)?.['laravel/framework']
  return laravel ? { command: 'php artisan serve', port: 8000 } : null
}

const runsDevServer = (command: string) => /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve)|vite|vp|nuxt|nuxi|next)\b/.test(command)

function scriptPort(script: string): number | null {
  const match = /(?:--port|-p)(?:=|\s+)(\d{2,5})\b/.exec(script)
  return match ? Number(match[1]) : null
}

function viteConfigPort(read: ReadFile): number | null {
  const config = (VITE_CONFIG_FILES.map(read).find(text => text !== null) ?? '').replace(/^\s*\/\/.*$/gm, '')
  // A second port, such as the one of hot reloading or of the preview, makes it a guess.
  const ports = config.match(/\b(?:\w*Port|port)\s*:/g) ?? []
  const match = /\bserver\s*:\s*\{(?:(?!\bpreview\b)[\s\S])*?\bport\s*:\s*(\d{2,5})\b/.exec(config)
  return match && ports.length === 1 ? Number(match[1]) : null
}

function ddevPort(ddev: DdevConfigFile | null, tool: string): number | null {
  const ports = ddev?.extraPorts ?? []
  const named = ports.find(p => p.name.toLowerCase().includes(tool))
  return (named ?? (ports.length === 1 ? ports[0] : undefined))?.port ?? null
}

function readJson(read: ReadFile, path: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(read(path) ?? 'null')
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null
  }
  catch {
    return null
  }
}

function runsOnLaravel(composer: Record<string, unknown> | null): boolean {
  const range = (composer?.require as Record<string, unknown> | undefined)?.['craftcms/cms']
  return (semver.coerce(String(range))?.major ?? 0) >= 6
}

function installsComposer(composer: Record<string, unknown> | null): boolean {
  if (!composer) return false
  if (composer.autoload) return true
  const deps = { ...(composer.require as Record<string, unknown> | undefined), ...(composer['require-dev'] as Record<string, unknown> | undefined) }
  return Object.keys(deps).some(name => name.includes('/'))
}

function findBuildScript(scripts: unknown): string | null {
  if (!scripts || typeof scripts !== 'object') return null
  const record = scripts as Record<string, unknown>
  return BUILD_SCRIPTS.find(name => typeof record[name] === 'string' && !/(?:^|\s)-{0,2}watch\b/.test(record[name])) ?? null
}
