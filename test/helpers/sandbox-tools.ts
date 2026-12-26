import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const SANDBOX = resolve(import.meta.dirname, '../../sandbox')

// What the server stages at boot, without which no sandbox starts.
export function stageSandboxScripts(dataDir: string): void {
  const tools = join(dataDir, 'tools')
  mkdirSync(tools, { recursive: true })
  for (const entry of readdirSync(SANDBOX, { withFileTypes: true })) {
    if (entry.isFile()) copyFileSync(join(SANDBOX, entry.name), join(tools, entry.name))
  }
}
